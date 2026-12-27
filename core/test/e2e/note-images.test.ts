import { mkdir, open, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultLimits } from '../../api/limits.ts'
import type { Capability } from '../../api/capabilities.ts'
import type { Mark } from '../../api/editor.ts'
import { noteParser } from '../../frontend/editor/markdown.ts'
import { rowOf } from '../trusted-rows.ts'
import { FIRST_IN_LINE_WAIT } from '../waits.ts'
import { cleanup, counting, logged, pageAt, pluginWorker, resize, tick, until, visibleWindows } from './helpers.ts'
import { caretAt, commit, compose, doc, edits, read, saved, settle, started as startedWith, state } from './marking.ts'

// EP-19.9.2: the picture the drawer draws over a picture's Markdown, loaded from the notes folder through the images host
// for the plugin whose mark names it, and its text whenever it can't be shown

afterEach(cleanup)

// A real 1x1 png
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201ab4f5e0b0000000049454e44ae426082', 'hex')
const svg = (width: number, height: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="teal"/></svg>`
// A plugin that reads the notes and no picture
const notesOnly: Capability[] = [{ type: 'luoshu.read', paths: ['**/*.md', '*.md'] }, { type: 'ui.decoration' }]

// An image mark for each image the parse finds
function imagesIn(text: string): Mark[] {
  const marks: Mark[] = []
  noteParser.parse(text).iterate({ enter: node => void (node.name === 'Image' && marks.push({ kind: 'image', from: node.from, to: node.to })) })
  return marks
}

// a.md open with the plugins, these files beside it and the caret at its end, every picture main is asked for and every
// address the page loads one from kept from here on
async function started(text: string, files: Record<string, string | Buffer> = {}, grants: Record<string, Capability[]> = { pictures: read }) {
  const hetu = await startedWith(text, grants)
  const { app, editor, folder } = hetu
  for (const [name, bytes] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true })
    await writeFile(path.join(folder, name), bytes)
  }
  await app.evaluate(({ ipcMain }) => {
    const asked: string[] = []
    Object.assign(globalThis, { asked })
    ipcMain.on('hetu:window', (_event, message: { action?: string, args?: { plugin: string, path: string } }) => {
      if (message.action === 'editor.image') asked.push(`${message.args!.plugin} ${message.args!.path}`)
    })
  })
  await editor.evaluate(() => {
    const { set, get } = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
    const scope = window as unknown as { loads: string[], ended: string[], held: (() => void)[] | null }
    Object.assign(scope, { loads: [], ended: [], held: null })
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      configurable: true, get,
      set(this: HTMLImageElement, url: string) {
        scope.loads.push(url)
        for (const how of ['load', 'error']) this.addEventListener(how, () => scope.ended.push(how))
        const go = () => set!.call(this, url)
        if (scope.held === null) go()
        else scope.held.push(go)
      },
    })
  })
  await caretAt(editor, text.length)
  return {
    ...hetu,
    asked: () => app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked),
    loads: () => editor.evaluate(() => (window as unknown as { loads: string[] }).loads),
    // How each load that ended did
    ended: () => editor.evaluate(() => (window as unknown as { ended: string[] }).ended),
    // The page's loads wait from here on until let go
    hold: () => editor.evaluate(() => void ((window as unknown as { held: unknown }).held = [])),
    letGo: () => editor.evaluate(() => {
      const scope = window as unknown as { held: (() => void)[] | null }
      const waiting = scope.held ?? []
      scope.held = null
      for (const go of waiting) go()
    }),
  }
}

const pictures = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-hetu-image img')
const words = (editor: Page) => pictures(editor).evaluateAll(found => found.map(image => (image as HTMLImageElement).alt))
const drawn = async (editor: Page, ...alts: string[]) => {
  await until(async () => JSON.stringify(await words(editor)) === JSON.stringify(alts), `the pictures ${alts.join(', ')}`)
  await settle(editor)
}
// The note's text as it is read on screen, each picture as <its words>
const onScreen = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-line').evaluateAll(lines => lines.map(line => {
  const copy = line.cloneNode(true) as HTMLElement
  for (const image of copy.querySelectorAll('.cm-hetu-image img')) image.replaceWith(`<${(image as HTMLImageElement).alt}>`)
  return copy.textContent
}))
const middle = async (editor: Page, nth = 0) => {
  const box = (await pictures(editor).nth(nth).boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2] as const
}
async function stop(app: ElectronApplication, editor: Page, dataDir: string, id: string): Promise<void> {
  await tick(FIRST_IN_LINE_WAIT)
  await editor.getByRole('button', { name: 'Plugins and security' }).click()
  const trusted = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  await tick(FIRST_IN_LINE_WAIT)
  const row = rowOf(trusted, `folder:${id}`)
  await row.getByRole('button', { name: id, exact: true }).click()
  await row.getByRole('button', { name: `Stop ${id}`, exact: true }).click()
  await until(() => logged(dataDir, 'plugin.stopped', { plugin: id }))
}

const TEXT = 'top line\n\nsee ![a cat](cat.svg) here\n\nend'
const from = TEXT.indexOf('![')
const to = TEXT.indexOf(')') + 1
const cat = { 'cat.svg': svg(120, 90) }

describe('a marked picture', () => {
  it('that the plugin may read shows from the note\'s text, asked for and loaded once, with its words and no URL told to the plugin', async () => {
    const text = 'x ![one](pics/dot.png) ![two](/pics/a%20b.svg "t") ![three](./pics/../cat.svg) end'
    const { editor, plugin, asked, loads, ended } = await started(text, { ...cat, 'pics/dot.png': PNG, 'pics/a b.svg': svg(20, 10) })
    const worker = await plugin('pictures')
    expect(await worker.marks(imagesIn(text))).toBe(null)
    await drawn(editor, 'one', 'two', 'three')
    expect(await onScreen(editor)).toEqual(['x <one> <two> <three> end'])
    expect(await asked()).toEqual(['pictures pics/dot.png', 'pictures pics/a b.svg', 'pictures cat.svg'])
    expect((await loads()).every(url => /^hetu:\/\/images\/[0-9a-f]{32}$/.test(url))).toBe(true)
    expect(await ended()).toEqual(['load', 'load', 'load'])
    expect(await pictures(editor).evaluateAll(found => found.map(each => [(each as HTMLImageElement).naturalWidth, each.getAttribute('draggable')]))).toEqual([[1, 'false'], [20, 'false'], [120, 'false']])
    expect([await doc(editor), await worker.heard()]).toEqual([text, []])
  })

  it('that the plugin may not read stays text, and nothing is loaded', async () => {
    const { editor, plugin, asked, loads } = await started(TEXT, cat, { pictures: notesOnly })
    expect(await (await plugin('pictures')).marks(imagesIn(TEXT))).toBe(null)
    await until(async () => (await asked()).length === 1)
    // A picture shown late would come within this time, so 300 ms is given before the note is read as still text
    await tick(300)
    expect([await onScreen(editor), await loads(), await asked()]).toEqual([TEXT.split('\n'), [], ['pictures cat.svg']])
  })

  it('on the web, outside the notes folder or not called like a picture stays text and is never asked for', async () => {
    const server = await counting()
    const text = [
      `![w](${server.url}x.png)`, `![s](${server.url.replace('http:', '')}x.png)`, '![d](data:image/png;base64,AAAA)', '![u](../cat.svg)', '![n](../notes/cat.svg)', '![e](%2e%2e/cat.svg)', '![c](C:/cat.svg)', '![f](file:///cat.svg)',
      '![x](cat.txt)', '![g](.git/cat.svg)', '![k](pics.svg/..)', 'end',
    ].join('\n')
    const { editor, plugin, asked, loads } = await started(text, { ...cat, 'cat.txt': svg(9, 9), '.git/cat.svg': svg(9, 9) })
    expect(await (await plugin('pictures')).marks(imagesIn(text))).toBe(null)
    // An ask or a load sent late would come within this time, so 500 ms is given before none is read
    await tick(500)
    expect([await asked(), await loads(), server.hits()]).toEqual([[], [], 0])
    expect(await onScreen(editor)).toEqual(text.split('\n'))
    expect(await editor.locator('.cm-hetu-image').count()).toBe(0)
  })

  it('that is missing, no picture inside or past the most a note may hold stays text, asked for once', async () => {
    const text = '![gone](gone.png) ![words](words.png) ![html](html.svg) ![huge](huge.png) ![ok](cat.svg) end'
    const { editor, folder, plugin, asked, ended } = await started(text, { ...cat, 'words.png': 'just words', 'html.svg': '<html><body>no</body></html>' })
    const huge = await open(path.join(folder, 'huge.png'), 'w')
    await huge.write(PNG)
    await huge.truncate(defaultLimits.resultBytes + 1)
    await huge.close()
    expect(await (await plugin('pictures')).marks(imagesIn(text))).toBe(null)
    await until(async () => (await ended()).length === 5)
    await drawn(editor, 'ok')
    expect([...await ended()].sort()).toEqual(['error', 'error', 'error', 'error', 'load'])
    expect(await onScreen(editor)).toEqual(['![gone](gone.png) ![words](words.png) ![html](html.svg) ![huge](huge.png) <ok> end'])
    expect(await asked()).toHaveLength(5)
  })

  it('is no wider than the note and at most 480 px tall, its shape kept, and widens no note', async () => {
    const text = '![wide](wide.svg)\n![tall](tall.svg)\n![big](big.svg)\n![small](cat.svg)\nend'
    const { app, editor, plugin } = await started(text, { ...cat, 'wide.svg': svg(4000, 400), 'tall.svg': svg(100, 2000), 'big.svg': svg(6000, 6000) })
    await (await plugin('pictures')).marks(imagesIn(text))
    await drawn(editor, 'wide', 'tall', 'big', 'small')
    for (const width of [1000, 420]) {
      await resize(app, editor, width)
      await settle(editor)
      const got = await editor.evaluate(() => {
        const line = document.querySelector('.editor:not([hidden]) .cm-line')!
        const style = getComputedStyle(line)
        const scroller = document.querySelector('.editor:not([hidden]) .cm-scroller')!
        return {
          room: line.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), over: scroller.scrollWidth - scroller.clientWidth,
          sizes: [...document.querySelectorAll('.editor:not([hidden]) .cm-hetu-image img')].map(image => [image.getBoundingClientRect().width, image.getBoundingClientRect().height] as const),
        }
      })
      expect(got.over, String(width)).toBe(0)
      const [wide, tall, big, small] = got.sizes as [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]]
      expect(wide[0]).toBeCloseTo(got.room, 0)
      expect(wide[1]).toBeCloseTo(wide[0] / 10, 0)
      expect([tall, small]).toEqual([[24, 480], [120, 90]])
      expect(big[0]).toBeCloseTo(Math.min(480, got.room), 0)
      expect(big[1]).toBeCloseTo(big[0], 0)
    }
  })

  it('whose text changes while it loads is dropped: with the caret in it, from outside to another path, and a move keeps its element', async () => {
    const { editor, folder, plugin, asked, loads, hold, letGo } = await started(TEXT, { ...cat, 'dog.svg': svg(50, 40) })
    const worker = await plugin('pictures')
    await hold()
    await worker.marks(imagesIn(TEXT))
    await until(async () => (await loads()).length === 1)
    await caretAt(editor, from + 4)
    await letGo()
    await tick(300) // a picture put in late has no event, so 300 ms is given before none is read
    expect([await words(editor), await onScreen(editor)]).toEqual([[], TEXT.split('\n')])
    await hold()
    await caretAt(editor, 0)
    await until(async () => (await loads()).length === 2)
    const dog = TEXT.replace('cat.svg', 'dog.svg')
    await writeFile(path.join(folder, 'a.md'), dog)
    await until(async () => (await doc(editor)) === dog)
    await until(async () => (await loads()).length === 3)
    await letGo()
    await drawn(editor, 'a cat')
    expect(await pictures(editor).evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(50)
    expect((await asked()).slice(-2)).toEqual(['pictures cat.svg', 'pictures dog.svg'])
    // A change of the text above it from outside
    await pictures(editor).evaluate(image => Object.assign(window, { kept: image }))
    await writeFile(path.join(folder, 'a.md'), `more\n${dog}`)
    await until(async () => (await doc(editor)) === `more\n${dog}`)
    await drawn(editor, 'a cat')
    expect(await pictures(editor).evaluate(image => image === (window as unknown as { kept: unknown }).kept)).toBe(true)
    expect(await asked()).toHaveLength(3)
  })

  it('goes with its plugin, stopped with the picture drawn or while it loads', async () => {
    for (const loading of [false, true]) {
      const { app, editor, dataDir, plugin, loads, hold, letGo } = await started(TEXT, cat)
      const worker = await plugin('pictures')
      if (loading) await hold()
      await worker.marks(imagesIn(TEXT))
      await until(async () => (await loads()).length === 1)
      if (!loading) await drawn(editor, 'a cat')
      await stop(app, editor, dataDir, 'pictures')
      await until(async () => (await editor.locator('.cm-hetu-image').count()) === 0)
      await letGo()
      await tick(300) // a picture put in late has no event, so 300 ms is given before none is read
      expect([await words(editor), await onScreen(editor)], String(loading)).toEqual([[], TEXT.split('\n')])
      await cleanup()
    }
  })

  // R1: a picture shows by the read of a plugin whose mark names it. One that reads it and marks another doesn't lend its read
  it('marked by two plugins is drawn once by the one that reads it, and goes when that one takes its mark back', async () => {
    const text = 'x ![one](cat.svg) ![two](dog.svg) end'
    const [one, two] = imagesIn(text) as [Mark, Mark]
    const { editor, plugin, asked } = await started(text, { ...cat, 'dog.svg': svg(50, 40) }, { aaa: notesOnly, bbb: read })
    const [blind, reader] = [await plugin('aaa'), await plugin('bbb')]
    await reader.marks([one])
    await drawn(editor, 'one')
    await blind.marks([one, two])
    await until(async () => (await asked()).includes('aaa dog.svg'))
    await drawn(editor, 'one')
    expect(await onScreen(editor)).toEqual(['x <one> ![two](dog.svg) end'])
    expect(await asked()).not.toContain('bbb dog.svg')
    await reader.marks([])
    await drawn(editor)
    await tick(300) // a picture put in late has no event, so 300 ms is given before the note is read as text
    expect(await onScreen(editor)).toEqual([text])
  })

  it('is asked for from the note\'s new folder once hetu moved the note', async () => {
    const mover: Capability[] = [{ type: 'luoshu.read', paths: ['**'] }, { type: 'luoshu.write', paths: ['**'] }]
    const { app, editor, plugin, asked } = await started(TEXT, { ...cat, 'sub/cat.svg': svg(33, 22) }, { pictures: read, mover })
    await (await plugin('pictures')).marks(imagesIn(TEXT))
    await drawn(editor, 'a cat')
    const width = () => pictures(editor).evaluateAll(found => found.map(image => (image as HTMLImageElement).naturalWidth))
    expect(await width()).toEqual([120])
    await (await pluginWorker(app, 'mover')).evaluate(() => (globalThis as unknown as { ctx: { luoshu: { move(args: object): Promise<unknown> } } }).ctx.luoshu.move({ from: 'a.md', to: 'sub/a.md' }))
    await until(async () => JSON.stringify(await width()) === '[33]', 'the picture beside the note where it is now')
    expect(await asked()).toEqual(['pictures cat.svg', 'pictures sub/cat.svg'])
  })
})

describe('the caret and a picture', () => {
  it('shows the Markdown in it and at its edges, the picture again once it leaves', async () => {
    const { editor, plugin } = await started(TEXT, cat)
    await (await plugin('pictures')).marks(imagesIn(TEXT))
    for (const at of [from, from + 1, to - 1, to]) {
      await caretAt(editor, 0)
      await drawn(editor, 'a cat')
      await caretAt(editor, at)
      expect([await words(editor), await onScreen(editor)], String(at)).toEqual([[], TEXT.split('\n')])
    }
    await caretAt(editor, from - 1)
    await drawn(editor, 'a cat')
    // Into it by an arrow and out on its far side
    await editor.keyboard.press('ArrowRight')
    await settle(editor)
    expect([(await state(editor)).head, await words(editor)]).toEqual([from, []])
    for (let at = from; at <= to; at++) await editor.keyboard.press('ArrowRight')
    await drawn(editor, 'a cat')
    expect((await state(editor)).head).toBe(to + 1)
    await editor.keyboard.press('ArrowLeft')
    await settle(editor)
    expect([(await state(editor)).head, await words(editor)]).toEqual([to, []])
    // A selection over it whole leaves it drawn
    await caretAt(editor, 0, TEXT.length)
    await drawn(editor, 'a cat')
  })

  it('goes into it on a plain click, and a press dragged from it moves nothing', async () => {
    const { editor, plugin } = await started(TEXT, cat)
    await (await plugin('pictures')).marks(imagesIn(TEXT))
    await caretAt(editor, 3)
    await drawn(editor, 'a cat')
    const [x, y] = await middle(editor)
    await editor.evaluate(() => {
      Object.assign(window, { drags: 0 })
      document.addEventListener('dragstart', () => void (window as unknown as { drags: number }).drags++, true)
    })
    await editor.mouse.move(x, y)
    await editor.mouse.down()
    for (let i = 1; i <= 10; i++) await editor.mouse.move(x + i * 8, y - i * 6)
    await editor.mouse.up()
    await settle(editor)
    expect([await state(editor), await words(editor), await editor.evaluate(() => (window as unknown as { drags: number }).drags)]).toEqual([{ doc: TEXT, anchor: 3, head: 3 }, ['a cat'], 0])
    await editor.mouse.click(x, y)
    await settle(editor)
    expect([await state(editor), await words(editor)]).toEqual([{ doc: TEXT, anchor: from + 2, head: from + 2 }, []])
    expect(await editor.evaluate(() => document.activeElement?.classList.contains('cm-content'))).toBe(true)
    await editor.keyboard.type('Z')
    await settle(editor)
    expect(await doc(editor)).toBe(TEXT.replace('a cat', 'Za cat'))
  })

  // A note shorter than its pane, whose own height a picture doesn't change
  it('leaves each line below it where a click finds it, once it is drawn and once it is text again', async () => {
    const text = 'top line\n\n![a cat](cat.svg)\n\nfirst below\nsecond below\nthird below\n\nend here'
    const { editor, folder, plugin, hold, letGo } = await started(text, cat)
    const clicked = async () => {
      const got: string[] = []
      for (const line of ['first below', 'second below', 'third below', 'end here', 'top line']) {
        const box = (await editor.locator('.editor:not([hidden]) .cm-line', { hasText: line }).boundingBox())!
        await editor.mouse.click(box.x + 30, box.y + box.height / 2)
        await settle(editor)
        got.push(text.slice(0, (await state(editor)).head).split('\n').length === text.slice(0, text.indexOf(line)).split('\n').length ? line : `not ${line}`)
      }
      return got
    }
    const every = ['first below', 'second below', 'third below', 'end here', 'top line']
    await (await plugin('pictures')).marks(imagesIn(text))
    await drawn(editor, 'a cat')
    expect(await clicked()).toEqual(every)
    // The file goes. The picture asked for again keeps its place for as long as its load takes, a few frames here, until it
    // is refused
    await rm(path.join(folder, 'cat.svg'))
    await caretAt(editor, text.indexOf('cat.svg'))
    await hold()
    await caretAt(editor, 0)
    const kept = editor.locator('.editor:not([hidden]) .cm-hetu-image-box')
    expect(await kept.count()).toBe(1)
    await letGo()
    await until(async () => await kept.count() === 0, 'the picture refused')
    await settle(editor)
    expect(await onScreen(editor)).toEqual(text.split('\n'))
    expect(await clicked()).toEqual(every)
  })

  it('shows its Markdown on an Alt+click', async () => {
    const { editor, plugin } = await started(TEXT, cat)
    await (await plugin('pictures')).marks(imagesIn(TEXT))
    for (const share of [0.2, 0.8]) {
      await caretAt(editor, 0)
      await drawn(editor, 'a cat')
      const box = (await pictures(editor).boundingBox())!
      await editor.keyboard.down('Alt')
      await editor.mouse.click(box.x + box.width * share, box.y + box.height / 2)
      await editor.keyboard.up('Alt')
      await settle(editor)
      expect([await words(editor), await onScreen(editor)], String(share)).toEqual([[], TEXT.split('\n')])
    }
  })

  it('opens nothing on a Ctrl or Cmd click on the picture, a link around it neither', async () => {
    const text = 'top\n\n[![a cat](cat.svg)](b.md) and [text](b.md)\n\nend'
    const link = (words: string): Mark => ({ kind: 'link', from: text.indexOf(words), to: text.indexOf(words) + words.length, id: 'l' })
    const { editor, plugin } = await started(text, { ...cat, 'b.md': 'other' })
    const worker = await plugin('pictures')
    await worker.marks([...imagesIn(text), link('[![a cat](cat.svg)](b.md)'), { ...link('[text](b.md)'), id: 'm' } as Mark])
    await drawn(editor, 'a cat')
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control'
    for (const share of [0.1, 0.5, 0.9]) {
      await caretAt(editor, 0)
      await drawn(editor, 'a cat')
      const box = (await pictures(editor).boundingBox())!
      await editor.keyboard.down(mod)
      await editor.mouse.click(box.x + box.width * share, box.y + box.height * share)
      await editor.keyboard.up(mod)
      await settle(editor)
    }
    expect((await worker.heard()).filter(topic => topic === 'editor.link')).toEqual([])
    // The same click on the other link's text is told, so the clicks above were ones that would have been
    const box = (await editor.locator('.editor:not([hidden]) .cm-hetu-link', { hasText: 'text' }).last().boundingBox())!
    await editor.keyboard.down(mod)
    await editor.mouse.click(box.x + 12, box.y + box.height / 2)
    await editor.keyboard.up(mod)
    await until(async () => (await worker.heard()).includes('editor.link'))
    expect(await editor.locator('#title').innerText()).toBe('a.md')
  })
})

describe('typing beside a picture', () => {
  it('is undone step by step, a delete of the picture and of a part of it too', async () => {
    const { editor, dataDir, plugin } = await started(TEXT, cat)
    const worker = await plugin('pictures')
    await worker.marks(imagesIn(TEXT))
    await drawn(editor, 'a cat')
    await caretAt(editor, from, to)
    await editor.keyboard.press('Backspace')
    await settle(editor)
    expect(await doc(editor)).toBe(TEXT.slice(0, from) + TEXT.slice(to))
    await editor.keyboard.press('ControlOrMeta+z')
    await settle(editor)
    expect(await doc(editor)).toBe(TEXT)
    await worker.marks(imagesIn(TEXT))
    await caretAt(editor, 0)
    await drawn(editor, 'a cat')
    await editor.keyboard.type('Z')
    await settle(editor)
    expect([await doc(editor), await words(editor)]).toEqual([`Z${TEXT}`, ['a cat']])
    await editor.keyboard.press('ControlOrMeta+z')
    await settle(editor)
    expect([await doc(editor), await words(editor)]).toEqual([TEXT, ['a cat']])
    await editor.keyboard.type('Y')
    // The human's own change, so its save names no plugin
    expect(await saved(editor, dataDir, 1)).toEqual([null])
  })

  it('loses one character to a Backspace or Delete next to it, which shows its Markdown and never takes it whole', async () => {
    const { editor, plugin } = await started(TEXT, cat)
    const worker = await plugin('pictures')
    for (const [at, key, left] of [
      [to + 1, 'Backspace', TEXT.slice(0, to) + TEXT.slice(to + 1)], [from - 1, 'Delete', TEXT.slice(0, from - 1) + TEXT.slice(from)],
      [to, 'Backspace', TEXT.slice(0, to - 1) + TEXT.slice(to)], [from, 'Delete', TEXT.slice(0, from) + TEXT.slice(from + 1)], [from, 'Backspace', TEXT.slice(0, from - 1) + TEXT.slice(from)],
    ] as const) {
      await caretAt(editor, 0)
      await worker.marks(imagesIn(TEXT))
      await drawn(editor, 'a cat')
      await caretAt(editor, at)
      await editor.keyboard.press(key)
      await settle(editor)
      expect([await doc(editor), await words(editor)], `${key} at ${at}`).toEqual([left, []])
      await editor.keyboard.press('ControlOrMeta+z')
      await settle(editor)
      expect(await doc(editor)).toBe(TEXT)
    }
  })

  it('composes with an input method beside it, at its edges and in its text as in plain text, a picture that loads meanwhile too', async () => {
    const { app, editor, plugin, loads, hold, letGo } = await started(TEXT, cat)
    const worker = await plugin('pictures')
    const composed = async (at: number, meanwhile?: () => Promise<void>) => {
      for (const text of ['n', 'ni', 'nih']) await compose(app, text)
      await settle(editor)
      await meanwhile?.()
      await commit(app, '你')
      await settle(editor)
      expect(await doc(editor), String(at)).toBe(`${TEXT.slice(0, at)}你${TEXT.slice(at)}`)
      await editor.keyboard.press('ControlOrMeta+z')
      await settle(editor)
      expect(await doc(editor), String(at)).toBe(TEXT)
    }
    for (const at of [from - 1, from, from + 4, to - 1, to, to + 1, to + 3]) {
      await caretAt(editor, 0)
      await worker.marks(imagesIn(TEXT))
      await drawn(editor, 'a cat')
      await caretAt(editor, at)
      await composed(at)
    }
    await caretAt(editor, 0)
    await worker.marks([])
    await hold()
    const before = (await loads()).length
    await caretAt(editor, to + 1)
    await worker.marks(imagesIn(TEXT))
    await until(async () => (await loads()).length === before + 1)
    await composed(to + 1, async () => {
      await letGo()
      await drawn(editor, 'a cat')
    })
  })
})

describe('a scroll past pictures', () => {
  it('back up moves what is on screen by what the wheel moves, their heights remembered', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i}`)
    const text = [...lines, ...Array.from({ length: 8 }, (_, i) => `![p${i}](p${i}.svg)\n\nbetween ${i}\n`), ...Array.from({ length: 120 }, (_, i) => `last ${i}`)].join('\n')
    const { editor, plugin } = await started(text, Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i}.svg`, svg(200, 120 + 40 * i)])))
    await caretAt(editor, 0)
    await (await plugin('pictures')).marks(imagesIn(text))
    const box = (await editor.locator('.editor:not([hidden]) .cm-scroller').boundingBox())!
    await editor.mouse.move(box.x + 60, box.y + 200)
    const look = () => editor.evaluate(() => {
      const scroller = document.querySelector('.editor:not([hidden]) .cm-scroller')!
      const { top, bottom } = scroller.getBoundingClientRect()
      const seen = [...scroller.querySelectorAll('.cm-line')].filter(line => /^(?:line|between|last) \d+$/.test(line.textContent)).map(line => [line.textContent, line.getBoundingClientRect()] as const)
      return {
        at: scroller.scrollTop, end: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2, images: scroller.querySelectorAll('.cm-hetu-image img').length,
        seen: seen.filter(([, rect]) => rect.bottom > top && rect.top < bottom).map(([words, rect]) => [words, rect.top] as const),
      }
    })
    // Down to the end, where each picture has been drawn once
    let most = 0
    for (let now = await look(); !now.end; now = await look()) {
      await editor.mouse.wheel(0, 240)
      await settle(editor)
      most = Math.max(most, now.images)
    }
    expect(most).toBeGreaterThan(0)
    expect((await look()).images).toBe(0)
    let last = await look()
    let worst = 0
    let steps = 0
    while (last.at > 200) {
      await editor.mouse.wheel(0, -120)
      await settle(editor)
      const now = await look()
      for (const [words, top] of now.seen) {
        const was = last.seen.find(([before]) => before === words)
        if (was !== undefined) worst = Math.max(worst, Math.abs(top - was[1] - 120))
      }
      steps++
      last = now
    }
    expect(steps).toBeGreaterThan(10)
    expect(worst).toBeLessThan(3)
  })
})

describe('a hostile plugin', () => {
  it('draws no picture by a mark over text, more or less than a picture, code or frontmatter, and hears nothing', async () => {
    const text = `---\ncover: ![f](cat.svg)\n---\n\nPay 10 to [Bob](b.md)\n\n\`![c](cat.svg)\`\n\n${TEXT}`
    const { editor, plugin, asked } = await started(text, cat, { evil: edits })
    const evil = await plugin('evil')
    const at = text.indexOf('![a cat]')
    const image = (a: number, b: number): Mark => ({ kind: 'image', from: a, to: b })
    const [front, code] = [text.indexOf('![f]'), text.indexOf('![c]')]
    expect(await evil.marks([
      image(0, text.length), image(front, front + 13), image(code, code + 13), image(text.indexOf('Pay'), text.indexOf('b.md)') + 5), image(at, at + to - from + 1), image(at + 1, at + to - from), image(at, at + to - from - 1),
    ])).toBe(null)
    expect(await evil.marks([{ kind: 'image', from: at, to: at + to - from, path: 'secret.svg' } as unknown as Mark])).toBe('invalid')
    await tick(300) // a late ask has no event, so 300 ms is given before none is read
    expect([await asked(), await words(editor), await evil.heard()]).toEqual([[], [], []])
    await evil.marks([image(at, at + to - from)])
    await drawn(editor, 'a cat')
    expect(await evil.heard()).toEqual([])
  })
})
