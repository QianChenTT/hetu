import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import type { SecurityList } from '../api/actions.ts'
import type { Caller } from '../api/envelope.ts'
import { doorId } from '../api/ids.ts'
import type { Armed } from '../frontend/trusted/arming.ts'
import { LOOKING } from '../frontend/trusted/startup.ts'
import { screen, type Tab, TrustedPage } from '../frontend/trusted/view.ts'
import { WindowBody } from '../frontend/trusted/window.tsx'
import { cleanup, DOOR_CODE, filesFor, harness, tempBase, until, workerManifest } from './plugins-manager-fakes.ts'
import { TEST_BODY } from './waits.ts'

// The trusted window opened before the start has scanned the plugin folder, which waits for the door (EP-23.57)

afterEach(cleanup)
const trusted: Caller = { kind: 'window', role: 'trusted', n: 1 }
const page = new TrustedPage({ send: () => {}, listen: () => {} })
const kept = { drafts: {}, keep: () => {}, drop: () => {}, advanced: false, fold: () => {} }
const armed: Armed = { focus: false, request: null, staging: null, confirms: true, main: { input: true, confirm: true, says: null } }

// What the window says of the plugins on a tab, drawn from the list the core answers
const says = (list: SecurityList, tab: Tab, step: number | null = null) => {
  const html = renderToStaticMarkup(<WindowBody shown={{ screen: screen(list, null, tab, step), note: null, refused: false, asked: null }} armed={armed} page={page} kept={kept} said="" />)
  return {
    looking: html.includes(LOOKING), none: html.includes('No plugin is installed yet'), form: html.includes('data-key="link:'),
    fold: html.includes('>Install a plugin<'), row: html.includes('data-row="folder:search"'),
  }
}

describe('the trusted window before the plugin folder is scanned', () => {
  it.each([true, false])('says hetu is still looking and draws no install form, a plugin installed: %s', async installed => {
    const made = await harness({
      base: await tempBase(), door: DOOR_CODE, folder: installed ? { search: filesFor(workerManifest('search')) } : {}, behave: { [doorId]: { ready: false } },
    })
    const list = async () => await made.pluginsManager.serve({
      callId: 'c1', caller: trusted, root: trusted, action: 'security.list', args: undefined, deadline: Date.now() + TEST_BODY,
    }) as SecurityList
    const starting = made.pluginsManager.start()
    expect(await made.pluginsManager.pastCore()).toBe('up')
    await until(() => made.runtime.order().includes(doorId))
    const early = await list()
    const before = made.link.changes
    await starting
    const late = await list()
    expect([early.scanned, late.scanned]).toEqual([false, true])
    const waits = { looking: true, none: false, form: false, fold: false, row: false }
    expect([says(early, 'plugins'), says(early, 'start', 1)]).toEqual([waits, waits])
    expect(says(late, 'plugins')).toEqual({ looking: false, none: !installed, form: !installed, fold: installed, row: installed })
    expect(says(late, 'start', 1)).toMatchObject({ looking: false, form: true })
    // Windows read the list again only when told
    expect(made.link.changes).toBeGreaterThan(before)
  })
})
