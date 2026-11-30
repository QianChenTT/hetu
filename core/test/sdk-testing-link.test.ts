import { afterEach, describe, expect, it } from 'vitest'
import type { Mark } from '../api/editor.ts'
import { API_VERSION } from '../api/manifest.ts'
import { definePlugin, type PluginContext } from '../sdk/plugin.ts'
import { type FakeCore, fakeCore, FakeDrawer } from '../sdk/testing/index.ts'

// The fake drawer's link clicks, held to the rules hetu's drawer tells a link click by

const cores: FakeCore[] = []
afterEach(async () => {
  for (const made of cores.splice(0)) await made.close()
})

const link = (from: number, to: number, id: string): Mark => ({ kind: 'link', from, to, id })
const decorating = [{ type: 'luoshu.read', paths: ['notes/**'] }, { type: 'ui.decoration' }, { type: 'ui.edit', paths: ['notes/**'] }, { type: 'ui.command' }]

async function started(capabilities: object[] = decorating, notes: Record<string, string> = {}) {
  const drawer = new FakeDrawer()
  const made = fakeCore({ manifest: { id: 'links', name: 'Links', version: '1.0.0', api: `^${API_VERSION}`, entries: { worker: 'dist/worker.js' }, capabilities }, drawer, notes })
  cores.push(made)
  const heard: unknown[] = []
  let given: PluginContext | null = null
  await made.start(definePlugin({
    async start(ctx) {
      given = ctx
      ctx.editor.on('link', event => heard.push(event))
      if (capabilities.some(item => (item as { type: string }).type === 'ui.command')) await ctx.editor.bind([{ key: 'Mod-b', command: 'bold' }])
    },
  }))
  const heardNow = async () => {
    await new Promise(resolve => setTimeout(resolve, 5))
    return heard
  }
  return { drawer, ctx: given as unknown as PluginContext, heardNow }
}

describe("the fake drawer's link clicks", () => {
  it("tells the plugin a click on its link by id or place with the note's version and the id", async () => {
    const { drawer, ctx, heardNow } = await started()
    const instance = drawer.openNote('notes/a.md', 'see the note')
    await ctx.editor.decorate(instance, 0, 's', [link(4, 7, 'theNote')])
    drawer.type(instance, { from: 12, insert: '!' })
    expect(drawer.clickLink(instance, 'theNote')).toBe(true)
    expect(drawer.clickLink(instance, 6)).toBe(true)
    expect(drawer.clickLink(instance, 7)).toBe(false)
    expect(drawer.clickLink(instance, 'another')).toBe(false)
    expect(await heardNow()).toEqual([
      { v: 1, kind: 'event', topic: 'editor.link', instance, version: 1, id: 'theNote' },
      { v: 1, kind: 'event', topic: 'editor.link', instance, version: 1, id: 'theNote' },
    ])
  })

  it('moves a link with the text the human types and drops one whose text went, as hetu\'s drawer does', async () => {
    const { drawer, ctx, heardNow } = await started()
    const instance = drawer.openNote('notes/a.md', 'see the note')
    await ctx.editor.decorate(instance, 0, 's', [link(4, 7, 'moved'), link(8, 12, 'gone'), { kind: 'mark', from: 0, to: 3, style: 'em' }])
    drawer.type(instance, { from: 0, insert: 'ab ' })
    expect(drawer.clickLink(instance, 6)).toBe(false)
    expect(drawer.clickLink(instance, 7)).toBe(true)
    drawer.type(instance, { from: 11, to: 15 })
    expect(drawer.clickLink(instance, 'gone')).toBe(false)
    expect(drawer.marks.get(`${instance} s`)).toEqual([link(7, 10, 'moved'), { kind: 'mark', from: 0, to: 3, style: 'em' }])
    expect((await heardNow()).map(event => (event as { version: number, id: string }))).toEqual([expect.objectContaining({ version: 1, id: 'moved' })])
  })

  it('tells the innermost of two links and none on a tie, across sets', async () => {
    const { drawer, ctx, heardNow } = await started()
    const instance = drawer.openNote('notes/a.md', 'see the note')
    await ctx.editor.decorate(instance, 0, 'outer', [link(0, 12, 'outer')])
    await ctx.editor.decorate(instance, 0, 'inner', [link(4, 7, 'inner'), link(8, 12, 'left'), link(8, 12, 'right')])
    expect(drawer.clickLink(instance, 5)).toBe(true)
    expect(drawer.clickLink(instance, 'outer')).toBe(true)
    expect(drawer.clickLink(instance, 9)).toBe(false)
    expect(drawer.clickLink(instance, 'left')).toBe(false)
    expect((await heardNow()).map(event => (event as { id: string }).id)).toEqual(['inner', 'outer'])
  })

  it('tells nothing of a link past the text, on a note the plugin doesn\'t read or without ui.decoration', async () => {
    const { drawer, ctx, heardNow } = await started()
    const instance = drawer.openNote('notes/a.md', 'see the note')
    await ctx.editor.decorate(instance, 0, 's', [link(4, 99, 'past')])
    expect(drawer.clickLink(instance, 'past')).toBe(false)
    const other = drawer.openNote('elsewhere/b.md', 'see the note')
    drawer.marks.set(`${other} s`, [link(4, 7, 'unread')])
    expect(drawer.clickLink(other, 'unread')).toBe(false)
    const bare = await started([{ type: 'luoshu.read', paths: ['notes/**'] }])
    const note = bare.drawer.openNote('notes/a.md', 'see the note')
    bare.drawer.marks.set(`${note} s`, [link(4, 7, 'undecorated')])
    expect(bare.drawer.clickLink(note, 'undecorated')).toBe(false)
    expect(await heardNow()).toEqual([])
    expect(await bare.heardNow()).toEqual([])
  })

  it("closes the window an edit may place the cursor in answer to the human's key", async () => {
    const { drawer, ctx } = await started()
    const instance = drawer.openNote('notes/a.md', '**ab**')
    await ctx.editor.decorate(instance, 0, 's', [link(2, 4, 'a')])
    drawer.command('bold', instance, [{ anchor: 4, head: 4 }])
    drawer.clickLink(instance, 'a')
    await new Promise(resolve => setTimeout(resolve, 5))
    await expect(ctx.editor.edit(instance, 0, [4, [2, '**']], { anchor: 6, head: 6 })).rejects.toMatchObject({ code: 'not-granted' })
  })

  it('leaves that window open on a click on no link, which goes on as a plain one', async () => {
    const { drawer, ctx } = await started()
    const instance = drawer.openNote('notes/a.md', '**ab**')
    await ctx.editor.decorate(instance, 0, 's', [link(2, 4, 'a')])
    drawer.command('bold', instance, [{ anchor: 4, head: 4 }])
    expect(drawer.clickLink(instance, 0)).toBe(false)
    expect(drawer.clickLink(instance, 'missing')).toBe(false)
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(await ctx.editor.edit(instance, 0, [4, [2, '**']], { anchor: 6, head: 6 })).toEqual({ version: 1 })
  })
})

describe('the open a link click gives in the fake drawer', () => {
  const opening = [{ type: 'ui.view' }, { type: 'luoshu.read', paths: ['notes/**'] }, { type: 'ui.decoration' }, { type: 'ui.read', paths: ['**'] }]
  const notes = { 'notes/b.md': 'beta', 'notes/c.md': 'gamma', 'secret.md': 'hidden' }
  const text = 'see [the note](b.md) or [[wiki]] text'

  // A note holding links over its Markdown link and text, and whether the plugin's editor.open of a path came to the front
  async function linked() {
    const { drawer, ctx } = await started(opening, notes)
    const instance = drawer.openNote('notes/a.md', text)
    await ctx.editor.decorate(instance, 0, 's', [link(5, 13, 'theNote'), link(15, 19, 'left'), link(15, 19, 'right'), link(26, 30, 'wiki'), link(33, 37, 'text'), link(0, 37, 'wide')])
    const opens = async (path: string) => {
      const code = await ctx.editor.open(path).then(() => null, (err: { code: string }) => err.code)
      if (code !== null) return code
      const found = (await ctx.editor.instances()).find(each => each.path === path)
      if (found === undefined) return 'nothing'
      return drawer.front() === found.instance ? 'front' : 'background'
    }
    return { drawer, ctx, instance, opens }
  }

  it("is one editor.open in front, not the human's and left out of opened, the next in the background", async () => {
    const { drawer, instance, opens } = await linked()
    expect(drawer.front()).toBe(instance)
    expect(drawer.clickLink(instance, 'theNote')).toBe(true)
    expect(await opens('notes/b.md')).toBe('front')
    expect(drawer.isHuman(drawer.front()!)).toBe(false)
    expect(await opens('notes/c.md')).toBe('background')
    expect(drawer.opened).toEqual(['notes/c.md'])
  })

  it('brings a note the plugin opened before to the front', async () => {
    const { drawer, instance, opens } = await linked()
    expect(await opens('notes/b.md')).toBe('background')
    drawer.clickLink(instance, 'theNote')
    expect(await opens('notes/b.md')).toBe('front')
  })

  it('is none on a tie and ends with a press elsewhere or a click on no link or a tie', async () => {
    const { drawer, instance, opens } = await linked()
    drawer.clickLink(instance, 'left')
    expect(await opens('notes/b.md')).toBe('background')
    for (const press of [() => drawer.pressedElsewhere(), () => drawer.clickLink(instance, 1), () => drawer.clickLink(instance, 'left')]) {
      drawer.clickLink(instance, 'theNote')
      press()
      expect(await opens('notes/c.md')).toBe('background')
    }
  })

  it('is none on a wikilink, text or a mark wider than the Markdown link, each told all the same', async () => {
    const { drawer, instance, opens } = await linked()
    for (const at of ['wiki', 'text', 'wide']) {
      expect(drawer.clickLink(instance, at), at).toBe(true)
      expect(await opens('notes/b.md'), at).toBe('background')
    }
  })

  it('follows the text: a Markdown link typed round the mark gives it', async () => {
    const { drawer, instance, opens } = await linked()
    drawer.type(instance, [{ from: 33, insert: '[' }, { from: 37, insert: '](c.md)' }])
    drawer.clickLink(instance, 'text')
    expect(await opens('notes/b.md')).toBe('front')
  })

  it("is spent on a note outside the plugin's read, which opens nothing", async () => {
    const { drawer, instance, opens } = await linked()
    drawer.clickLink(instance, 'theNote')
    expect(await opens('secret.md')).toBe('not-granted')
    expect(await opens('notes/b.md')).toBe('background')
  })

  it('answers no front note once the one in front closed, which the fake does not model', async () => {
    const { drawer, instance } = await linked()
    drawer.closeNote(instance)
    expect(() => drawer.front()).toThrow('closed')
  })
})
