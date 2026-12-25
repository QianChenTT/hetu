import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SecurityList } from '../api/actions.ts'
import type { Caller } from '../api/envelope.ts'
import { folderSwitchLines } from '../api/folder-switch.ts'
import type { Armed } from '../frontend/trusted/arming.ts'
import type { Kept } from '../frontend/trusted/drawing.tsx'
import { FOLDER_PLACE, screen, type Tab, TrustedPage } from '../frontend/trusted/view.ts'
import { WindowBody } from '../frontend/trusted/window.tsx'
import { cleanup, harness } from './plugins-manager-fakes.ts'
import { TEST_BODY } from './waits.ts'

// What a switch of the notes folder does, as the Confirm, the Notes folder tab and the guide's pick step say it, over the
// list the plugins manager gives. The words are one source: planted ones, which no place could hold a copy of, are drawn
// at each

let planted: string[] | null = null
vi.mock('../api/folder-switch.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../api/folder-switch.ts')>()
  return { ...real, folderSwitchLines: (...args: Parameters<typeof real.folderSwitchLines>) => planted ?? real.folderSwitchLines(...args) }
})

afterEach(async () => {
  planted = null
  await cleanup()
})

const PLUGINS = 'Plugins keep their permissions in the folder you pick. A plugin allowed to read or change all notes can do that there too, one allowed only some paths can do it at the same paths there'
const PROGRAMS = 'Connected programs lose the access you gave them and have to ask again'
const OPEN_NOTES = 'Open notes are closed. Unsaved text is saved in the folder you are leaving, or kept as a draft for when you go back to it'
const SAME = 'This folder is already picked, so your notes, plugins and connected programs stay as they are'

const trusted: Caller = { kind: 'window', role: 'trusted', n: 1 }
const past: Armed = { focus: false, request: null, staging: null, confirms: true }
const kept: Kept = { drafts: {}, keep: () => {}, drop: () => {}, advanced: false, fold: () => {} }
const page = new TrustedPage({ send: () => {}, listen: () => {} })
// from is where the first request was pressed for, null for one another window asked for
const draw = (list: SecurityList, tab: Tab, from: string | null = null) => {
  const asked = from === null ? null : list.requests[0]?.id ?? null
  return renderToStaticMarkup(<WindowBody shown={{ screen: screen(list, null, tab, 0), note: null, refused: false, asked, from }} armed={past} page={page} kept={kept} said="" />)
}
const count = (markup: string, line: string) => markup.split(line).length - 1

// The security list with one folder picked, or none, and another asked for, each named under a temp folder
async function listed(picked: string | null, asked: string | null): Promise<SecurityList> {
  const made = await harness()
  await made.pluginsManager.start()
  const folder = (name: string) => path.join(made.base, name)
  if (picked !== null) await made.pluginsManager.apply({ kind: 'luoshu.pick', folder: folder(picked) })
  if (asked !== null) await made.pluginsManager.request({ kind: 'luoshu.pick', folder: folder(asked) }, trusted)
  return await made.pluginsManager.serve({ callId: 'list', caller: trusted, action: 'security.list', args: {}, deadline: Date.now() + TEST_BODY } as never) as SecurityList
}

describe('what a switch of the notes folder does', () => {
  it('is said of plugins, connected programs and open notes, and not of open notes with no folder picked yet', () => {
    expect(folderSwitchLines('/work')).toEqual([PLUGINS, PROGRAMS, OPEN_NOTES])
    expect(folderSwitchLines(null)).toEqual([PLUGINS, PROGRAMS])
  })

  it.each<[string, Tab, string | null, string | null]>([
    ['the Confirm', 'plugins', 'school', null],
    ['the Notes folder tab', 'notes', null, null],
    ['the guide\'s pick step', 'start', null, null],
  ])('is drawn from its one source at %s', async (_place, tab, asked, from) => {
    planted = ['a planted line', 'another planted line']
    const markup = draw(await listed('work', asked), tab, from)
    for (const line of planted) expect(count(markup, line), line).toBe(1)
    for (const line of [PLUGINS, PROGRAMS, OPEN_NOTES]) expect(markup).not.toContain(line)
  })

  it('stands on the Confirm of another folder', async () => {
    const [request] = (await listed('work', 'school')).requests
    expect(request!.text).toMatch(/^Use ".*school" as the notes folder$/)
    expect(request!.notes).toEqual([PLUGINS, PROGRAMS, OPEN_NOTES])
  })

  it('leaves the open notes alone out of the Confirm of the first folder', async () => {
    expect((await listed(null, 'work')).requests[0]!.notes).toEqual([PLUGINS, PROGRAMS])
  })

  // Its heading is that of a real switch, so the one line says that nothing happens
  it('says on the Confirm of the folder already picked that all stays, and nothing else', async () => {
    const [request] = (await listed('work', 'work')).requests
    expect(request!.text).toMatch(/^Use ".*work" as the notes folder$/)
    expect(request!.notes).toEqual([SAME])
  })

  it.each<Tab>(['notes', 'start'])('stands under the button of the %s tab, the open notes only once a folder is picked', async tab => {
    const first = draw(await listed(null, null), tab)
    expect(first.indexOf(PLUGINS)).toBeGreaterThan(first.indexOf('>Pick a folder</button>'))
    expect(first.indexOf(PROGRAMS)).toBeGreaterThan(first.indexOf(PLUGINS))
    expect(first).not.toContain(OPEN_NOTES)
    const later = draw(await listed('work', null), tab)
    expect(later.indexOf(PLUGINS)).toBeGreaterThan(later.search(/>Pick a(nother)? folder<\/button>/))
    expect(later.indexOf(PROGRAMS)).toBeGreaterThan(later.indexOf(PLUGINS))
    expect(later.indexOf(OPEN_NOTES)).toBeGreaterThan(later.indexOf(PROGRAMS))
  })

  it.each<Tab>(['notes', 'start'])('is said once while the Confirm stands in place of the button of the %s tab', async tab => {
    const markup = draw(await listed('work', 'school'), tab, FOLDER_PLACE)
    expect(markup).toContain('>Confirm</button>')
    for (const line of [PLUGINS, PROGRAMS, OPEN_NOTES]) expect(count(markup, line), line).toBe(1)
    // The Confirm of the folder already picked says its own line in their place
    const same = draw(await listed('work', 'work'), tab, FOLDER_PLACE)
    expect(count(same, SAME)).toBe(1)
    expect(same).not.toContain(PLUGINS)
  })

  it.each<Tab>(['notes', 'start'])('leaves the line of the folder already picked to the Confirm, never under the button of the %s tab', async tab => {
    expect(draw(await listed('work', null), tab)).not.toContain(SAME)
  })

  it('asks for no restart', async () => {
    const list = await listed('work', 'school')
    const start = draw(list, 'start')
    const guide = start.slice(start.indexOf('class="guide-step"'), start.indexOf('class="guide-moves"'))
    const tab = draw(list, 'notes')
    const section = tab.slice(tab.indexOf('<section class="luoshu"'), tab.indexOf('class="app-actions"'))
    for (const said of [guide, section, ...list.requests[0]!.notes]) {
      expect(said.length).toBeGreaterThan(0)
      expect(said).not.toMatch(/restart/i)
    }
  })
})
