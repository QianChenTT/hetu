import { afterEach, describe, expect, it } from 'vitest'
import { API_VERSION } from '../api/manifest.ts'
import { definePlugin, type PluginContext } from '../sdk/plugin.ts'
import { type FakeCore, fakeCore, FakeDrawer } from '../sdk/testing/index.ts'

// The fake drawer's pictures: the file hetu would ask for each of the plugin's image marks

const cores: FakeCore[] = []
afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const image = (from: number, to: number) => ({ kind: 'image' as const, from, to })
const reads = (...paths: string[]) => ({ type: 'luoshu.read', paths })
const decorates = [reads('**'), { type: 'ui.decoration' }]

async function started(capabilities: object[] = decorates) {
  const drawer = new FakeDrawer()
  const made = fakeCore({ manifest: { id: 'pictures', name: 'Pictures', version: '1.0.0', api: `^${API_VERSION}`, entries: { worker: 'dist/worker.js' }, capabilities }, drawer, notes: {} })
  cores.push(made)
  let given: PluginContext | null = null
  await made.start(definePlugin({
    start(ctx) {
      given = ctx
    },
  }))
  // The human's caret off every picture, as a new note's is at its start
  const openNote = (path: string, text: string) => {
    const instance = drawer.openNote(path, text)
    drawer.placeCaret(instance, text.length)
    return instance
  }
  return { drawer, openNote, ctx: given as unknown as PluginContext }
}

const text = '![](x.png) ![](../y.png) ![](../../z.png) ![](https://a.b/x.png) end'
const spans = [...text.matchAll(/!\[\]\([^)]*\)/g)].map(match => image(match.index, match.index + match[0].length))

describe("the fake drawer's pictures", () => {
  it('name the file each image mark\'s text names, once each in order, none outside the notes folder or on the web', async () => {
    const { drawer, openNote, ctx } = await started()
    const instance = openNote('notes/a.md', text)
    await ctx.editor.decorate(instance, 0, 's', [...spans].reverse())
    await ctx.editor.decorate(instance, 0, 't', [...spans, image(0, 9), image(1, 10), image(0, text.length), image(0, 900)])
    expect(drawer.images(instance)).toEqual([{ from: 0, to: 10, path: 'notes/x.png', alt: '' }, { from: 11, to: 24, path: 'y.png', alt: '' }])
  })

  it('are none without a mark, and only those the plugin\'s own luoshu.read reaches', async () => {
    const { drawer, openNote, ctx } = await started([reads('notes/**'), { type: 'ui.decoration' }])
    const instance = openNote('notes/a.md', text)
    expect(drawer.images(instance)).toEqual([])
    await ctx.editor.decorate(instance, 0, 's', spans)
    expect(drawer.images(instance).map(each => each.path)).toEqual(['notes/x.png'])
    const readsNoFile = await started([{ type: 'ui.read', paths: ['**'] }, { type: 'ui.decoration' }])
    const open = readsNoFile.openNote('notes/a.md', text)
    await readsNoFile.ctx.editor.decorate(open, 0, 's', spans)
    expect(readsNoFile.drawer.images(open)).toEqual([])
  })

  it('refuse a mark that names a path, the whole call with it', async () => {
    const { drawer, openNote, ctx } = await started()
    const instance = openNote('notes/a.md', text)
    await expect(ctx.editor.decorate(instance, 0, 's', [image(0, 10), { ...image(11, 24), path: 'secret.png', alt: '' } as never])).rejects.toMatchObject({ code: 'invalid' })
    expect(drawer.images(instance)).toEqual([])
  })

  it('follow the text as it changes, by the human or the plugin', async () => {
    const { drawer, openNote, ctx } = await started([...decorates, { type: 'ui.edit', paths: ['**'] }])
    const instance = openNote('notes/a.md', text)
    await ctx.editor.decorate(instance, 0, 's', [spans[0]!])
    const type = (change: { from: number, to?: number, insert?: string }) => {
      drawer.type(instance, change)
      drawer.placeCaret(instance, 0)
    }
    type({ from: 0, insert: 'ab ' })
    expect(drawer.images(instance)).toEqual([{ from: 3, to: 13, path: 'notes/x.png', alt: '' }])
    type({ from: 7, insert: 'q' })
    expect(drawer.images(instance)).toEqual([{ from: 3, to: 14, path: 'notes/qx.png', alt: '' }])
    await ctx.editor.edit(instance, 2, [[1], text.length + 3])
    expect(drawer.images(instance)).toEqual([{ from: 2, to: 13, path: 'notes/qx.png', alt: '' }])
    type({ from: 2, to: 3 })
    expect(drawer.images(instance)).toEqual([])
  })

  it('show their Markdown with the caret in them or at an edge, as a click puts it', async () => {
    const { drawer, openNote, ctx } = await started()
    const instance = openNote('notes/a.md', text)
    await ctx.editor.decorate(instance, 0, 's', spans)
    const drawn = () => drawer.images(instance).map(each => each.path)
    for (const [at, left] of [[0, ['y.png']], [5, ['y.png']], [10, ['y.png']], [11, ['notes/x.png']], [24, ['notes/x.png']], [25, ['notes/x.png', 'y.png']]] as const) {
      drawer.placeCaret(instance, at)
      expect(drawn(), String(at)).toEqual(left)
    }
    expect([drawer.clickImage(instance, 11), drawn()]).toEqual([true, ['notes/x.png']])
    // The one shown as text and one never drawn are no picture to click
    expect([drawer.clickImage(instance, 11), drawer.clickImage(instance, spans[2]!.from)]).toEqual([false, false])
  })
})
