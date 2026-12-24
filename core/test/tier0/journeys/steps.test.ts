import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import type { Instance } from '../instance.ts'
import { publicMessage } from '../public-report.ts'
import type { State } from '../state.ts'
import { focusWords, rowOf, typeInView } from './steps.ts'

// An editor window whose views are drawn in frames or from trees, and an instance telling how it was driven
function made(framed: boolean, dropped: number[] = []) {
  const url = 'hetu://search.views/1/search.html'
  const told: string[] = []
  const at = (path: string): object => ({
    path, count: async () => (framed ? 1 : 0), contentFrame: () => at(`${path} (its document)`),
    locator: (inside: string) => at(`${path} ${inside}`), evaluate: async () => url,
  })
  const editor = { locator: (selector: string) => at(selector) } as unknown as Page
  const instance = {
    click: async (target: { path: string }) => void told.push(`click ${target.path}`),
    keys: async (_page: Page, text: string) => void told.push(`keys ${text}`),
    frameKeys: async (text: string) => {
      told.push(`frameKeys ${text}`)
      return dropped
    },
    focus: async () => ({ main: [{ url: 'hetu://editor/', focused: true, focusedFrame: url }], pages: [] }),
  } as unknown as Instance
  return { editor, instance, told }
}

describe('steps in a view drawn from a tree or in a frame', () => {
  it('types into a tree\'s field through the page and into a frame\'s through its frame', async () => {
    const tree = made(false)
    await typeInView(tree.instance, tree.editor, 'search', 'word')
    expect(tree.told).toEqual(['click div[data-hetu-view][data-hetu-owner="search"] input', 'keys word'])
    const frame = made(true)
    await typeInView(frame.instance, frame.editor, 'search', 'word')
    expect(frame.told).toEqual(['click iframe[data-hetu-view][data-hetu-owner="search"] (its document) body input', 'frameKeys word'])
  })

  it('fails on a key dropped before the frame', async () => {
    const frame = made(true, [0])
    await expect(typeInView(frame.instance, frame.editor, 'search', 'word')).rejects.toThrow('keys dropped before search\'s frame')
  })

  it('finds a note\'s row in either', async () => {
    const path = async (framed: boolean) => (await rowOf(made(framed).editor, 'links', 'a.md') as unknown as { path: string }).path
    expect(await path(false)).toBe('div[data-hetu-view][data-hetu-owner="links"] [data-hetu-note-path="a.md"]')
    expect(await path(true)).toBe('iframe[data-hetu-view][data-hetu-owner="links"] (its document) body [data-hetu-note="a.md"]')
  })
})

describe('the words for focus not in Files', () => {
  const ticket = (n: number) => String(n).repeat(32)
  const files = `hetu://file-explorer.views/${ticket(1)}/dist/files.html`
  const page = 'hetu://editor/'
  type Where = { frame: string | null, active?: string | null, note?: 'current' | 'other', system?: string }
  const state = ({ frame, active = 'body', note, system }: Where) => ({
    title: 'Private title.md',
    editors: [{ instance: 'n1', current: note !== 'other', shown: true, focused: note !== undefined, text: 'private words' }],
    focus: {
      main: [page, 'hetu://trusted/'].filter(url => url !== page || frame !== 'gone').map(url => ({ url, focused: url === system || system === 'both', focusedFrame: url === page ? frame : null })),
      pages: [{ url: page, frames: [{ url: page, hasFocus: true, active }] }],
    },
  }) as unknown as State

  it.each<[string, Where, string[] | null, string]>([
    ['the note', { frame: page, active: 'div textbox', note: 'current' }, ['file-explorer', 'file-explorer'], 'in the editor page in the note in front, the system has it in no window of hetu, hetu logged frame.focus-taken for file-explorer'],
    ['a note behind', { frame: page, note: 'other', system: page }, [], 'in the editor page in a note not in front, the system has it in the editor window, hetu logged no frame.focus-taken'],
    ['the title', { frame: page, active: 'span #title' }, [], 'in the editor page on the note\'s title, the system has it in no window of hetu, hetu logged no frame.focus-taken'],
    ['nothing', { frame: page }, [], 'in the editor page on nothing in it, the system has it in no window of hetu, hetu logged no frame.focus-taken'],
    ['a button', { frame: page, active: 'button #private' }, [], 'in the editor page on another part of it, the system has it in no window of hetu, hetu logged no frame.focus-taken'],
    ['a page that could not be read', { frame: page, active: null }, [], 'in the editor page which could not be read, the system has it in no window of hetu, hetu logged no frame.focus-taken'],
    ['the note with a log that could not be read', { frame: page, note: 'current' }, null, 'in the editor page in the note in front, the system has it in no window of hetu, hetu\'s log could not be read'],
    ['a theft logged with what is no plugin id', { frame: page }, ['a private path/a.md'], 'in the editor page on nothing in it, the system has it in no window of hetu, hetu logged frame.focus-taken for no plugin'],
    ['no window', { frame: 'gone' }, [], 'unknown, main names no editor window, the system has it in no window of hetu, hetu logged no frame.focus-taken'],
    ['both windows', { frame: files, system: 'both' }, [], 'in Files for main and nowhere else for the page, the system has it in the editor window and the trusted window, hetu logged no frame.focus-taken'],
    ['no frame', { frame: null, system: 'hetu://trusted/' }, [], 'in no frame of the editor window, the system has it in the trusted window, hetu logged no frame.focus-taken'],
    ['another view', { frame: `hetu://search.views/${ticket(2)}/private.html` }, ['search', 'links'], 'in a frame of search, the system has it in no window of hetu, hetu logged frame.focus-taken for search, links'],
    ['an older Files frame', { frame: `hetu://file-explorer.views/${ticket(2)}/dist/files.html` }, [], 'in another frame of file-explorer, the system has it in no window of hetu, hetu logged no frame.focus-taken'],
    ['a page of no plugin', { frame: 'about:blank' }, [], 'in a frame of no plugin, the system has it in no window of hetu, hetu logged no frame.focus-taken'],
    ['Files and the note', { frame: files, note: 'current' }, [], 'in Files for main and in the note in front for the page, the system has it in no window of hetu, hetu logged no frame.focus-taken'],
  ])('name %s and reach a public log whole, with no text or path in them', (_, where, taken, words) => {
    const said = focusWords(state(where), files, taken === null ? null : [{ event: 'plugin.started', plugin: 'mcp' }, ...taken.map(plugin => ({ event: 'frame.focus-taken', plugin }))])
    expect(said).toBe(`D-746: focus is ${words}`)
    expect(publicMessage(`AssertionError: ${said}: expected 'hetu://editor/' to be '${files}' // Object.is equality\n at x`)).toBe(said)
  })
})
