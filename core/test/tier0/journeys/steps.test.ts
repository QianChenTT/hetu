import type { Page } from 'playwright'
import { describe, expect, it, vi } from 'vitest'
import type { Instance } from '../instance.ts'
import { publicMessage, publicReport } from '../public-report.ts'
import type { State } from '../state.ts'
import { focusWords, rowOf, typeInNote, typeInView } from './steps.ts'

// The note's reads are handed out in turn, the last one again and again, to the real wait cut short
const reads = vi.hoisted((): (State | Error)[] => [])
// The wait's limit, short so a case that never lands fails at once, as its reads answer at once
const wait = vi.hoisted(() => ({ within: 120 }))
vi.mock('../state.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../state.ts')>()
  const read = async () => {
    const next = reads.length > 1 ? reads.shift()! : reads[0]!
    if (next instanceof Error) throw next
    return next
  }
  return { ...real, readState: read, agree: (_instance: Instance, options: object) => real.settle(read, { ...options, within: wait.within, hold: 0 }) }
})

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

describe('typing into a note that does not land', () => {
  const PATH = 'Private folder/Private title.md'
  const HELD = 'private words /x/hetu/core/test/private.ts:1:1 '
  const TYPED = 'SECRET1 '
  const tab = 'Private folder/Private title.md'
  // A saved note whose file holds other words, so the wait's own error carries its text and path
  const note = (text: string | null, { instance = 'n1', disk = `private disk words ${PATH}` } = {}) => ({
    title: tab, noteBar: null, menu: null, favorites: null, files: null, drawer: [],
    editors: [{ instance, current: true, shown: true, focused: true, text }],
    tabs: [{ instance, text: tab, title: tab }],
    disk: { files: [PATH], texts: { [PATH]: disk } },
    focus: { main: [{ url: 'hetu://editor/', focused: true, focusedFrame: 'hetu://editor/' }], pages: [] },
  }) as unknown as State

  const typing = (after: (State | Error)[], { frameRead = async (): Promise<null> => null, within = 120 } = {}) => {
    wait.within = within
    reads.splice(0, reads.length, note(HELD), ...after)
    const editor = { locator: () => ({}), $: vi.fn(frameRead) }
    const instance = { click: async () => {}, keys: async () => {}, press: async () => {}, editor: async () => editor, data: '/nowhere/private' }
    return { editor, run: typeInNote(instance as unknown as Instance, editor as unknown as Page, TYPED) }
  }
  const failure = async (after: (State | Error)[], options?: Parameters<typeof typing>[1]) =>
    typing(after, options).run.then(() => { throw new Error('it landed') }, (error: Error) => error)
  const FOCUS = 'D-746: focus is in the editor page in the note in front, the system has it in the editor window, hetu logged no frame.focus-taken'

  it.each<[string, State, string]>([
    ['nothing', note(HELD), 'none of 8 characters'],
    ['some', note(`${HELD}SEC`), 'the note grew by 3 of 8 characters'],
    ['all of it, the places disagreeing', note(`${HELD}${TYPED}`), 'all 8 characters, but the wait gave up all the same'],
    ['other keys', note(`${HELD}private!`), 'the note changed by 8 characters, not as the 8 typed'],
    ['less than before', note('private'), 'the note changed by -40 characters, not as the 8 typed'],
    ['another note in front', note(`private other ${TYPED}`, { instance: 'n2' }), 'another note is in front'],
    ['a text that could not be read', note(null), 'the note could not be read'],
  ])('says %s and where focus was, with no text or path in the public log', async (_, state, amount) => {
    const error = await failure([state])
    const line = `the typed text did not land: ${amount}; ${FOCUS}`
    expect(error.message).toBe(line)
    const { lines } = publicReport({ testResults: [{ name: 'x/test/tier0/journeys/a.real.test.ts', status: 'failed', message: '', assertionResults: [{ fullName: 'a', title: 'a', status: 'failed', failureMessages: [error.stack!] }] }] } as never, false)
    expect(lines).toContain(`    ${line}`)
    expect(lines.join('\n')).not.toMatch(/private|SECRET|SEC\b/i)
    expect(String(error.cause)).toContain(state.editors[0]!.instance === 'n1' && state.editors[0]!.text === `${HELD}${TYPED}` ? 'disagree' : 'the action never landed')
  })

  it('says the last read failed, keeping the count of the one before', async () => {
    const error = await failure([note(`${HELD}SEC`), new Error(`${PATH} private`)])
    expect(error.message).toBe(`the typed text did not land: the note grew by 3 of 8 characters, and the last read failed; ${FOCUS}`)
    expect(publicMessage(`Error: ${error.message}`)).toBe(error.message)
  })

  it('says no read finished when none did', async () => {
    const error = await failure([new Error(`${PATH} private`)])
    expect(error.message).toBe('the typed text did not land: no read of the note finished, and the last read failed')
  })

  it('still says how much landed when where focus was cannot be read', async () => {
    const error = await failure([note(HELD)], { frameRead: async () => { throw new Error('private') } })
    expect(error.message).toBe('the typed text did not land: none of 8 characters')
  })

  it('looks for nothing more when the text lands', async () => {
    const landed = note(`${HELD}${TYPED}`, { disk: `${HELD}${TYPED}` })
    // A limit no stall reaches: a pass answers at its third read whatever the limit
    const { editor, run } = typing([landed], { within: 60_000 })
    await expect(run).resolves.toMatchObject({ editors: landed.editors })
    expect(editor.$).not.toHaveBeenCalled()
  })
})
