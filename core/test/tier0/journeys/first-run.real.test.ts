// Tier 0's first-run journeys on the driven build: the startup flow's folder pick and install, a broken zip, the same
// zip again, a plugin removed, the first write's Confirm and the door. Every Confirm goes through its delay check, and
// the editor window's places agree after each step it shows. Inside the delay only main's restart on focus is pressed,
// emitted in the press's own task: the restarts on show and on a load need the window really shown and are on Han's
// screen list, as are the real picker's refocus and hetu's own focus() bringing the window forward
import { lstat, readdir, stat, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { userInfo } from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import type { PendingRequest } from '../../../api/actions.ts'
import { pipeName } from '../../../api/pipe.ts'
import { FIRST_IN_LINE_MS, installProblemDenials, installProblemWords } from '../../../api/trusted.ts'
import { StateStore } from '../../../backend/boot/state.ts'
import { noticeText } from '../../../frontend/editor/shell.ts'
import { REQUEST_REFUSED, TOO_SOON } from '../../../frontend/trusted/words.ts'
import { Dropped } from '../input.ts'
import { EMITTED_SHOW, live, PICKER_FOCUS, profiles, start, tickClass4, until, type Instance } from '../instance.ts'
import { counted, logged, type Logged } from '../log.ts'
import { listenerOn, parentOf } from '../processes.ts'
import { agree } from '../state.ts'
import { openInstall, rowOf, switchOf } from '../../trusted-rows.ts'
import { CORE_ANSWER, SETTLED, WINDOW_PAINTED } from '../../waits.ts'
import { drawn, EMITTED_FOCUS, firstSeen, openRow, pressLive, pressDrawing, requestConfirm, settled, shown, throughDelay } from './trusted.ts'

const pair = { name: 'pair', plugins: ['file-explorer', 'links'] }
// The words each check reads, from where the page takes them, so a pin goes red on behaviour and not on wording
const notice = (kind: PendingRequest['kind'], plugin: string) => noticeText({ id: 'r', kind, plugin })
const NO_FOLDER = 'no notes folder is picked yet'
const notes = { 'a.md': '# a\n\nbody a\n' }
const pluginFolders = async (instance: Instance) => (await readdir(path.join(instance.data, 'plugins')).catch(() => [])).sort()
const confirmOf = (trusted: Page) => trusted.getByRole('button', { name: 'Confirm', exact: true })
const installOf = (trusted: Page) => trusted.locator('section.installing').getByRole('button', { name: 'Install', exact: true })
const fromZip = (trusted: Page) => trusted.getByRole('button', { name: 'Install from a zip' }).first()
const explorer = async (editor: Page) => {
  const element = await editor.waitForSelector('iframe[data-hetu-owner="file-explorer"]', { state: 'attached' })
  return (await element.contentFrame())!
}

// The Plugins tab, pressed until it is the one shown, since a redraw can replace the tab under the press. Each press
// made again is recorded with why, so a page redrawing under every press shows in the run record
const PRESSED_AGAIN = 'pressed the Plugins tab again after '
async function pluginsTab(instance: Instance, trusted: Page): Promise<void> {
  const tab = trusted.getByRole('tab', { name: /^Plugins/ })
  for (let tries = 0; await tab.getAttribute('aria-selected') !== 'true'; tries++) {
    if (tries === 3) throw new Error(`the Plugins tab never showed. The trusted window shows: ${await shown(trusted)}`)
    await pressLive(instance, tab).catch((err: unknown) => {
      // Replaced by a redraw mid press: pressed again
      if (!/not attached|detached|never held still|hits |left the page under the press/.test(String(err))) throw err
      instance.harnessed(`${PRESSED_AGAIN}${String(err).replace(/^Error: /, '').split('\n')[0]}`)
    })
  }
}

// Install from a zip through the picker as its close gives the trusted window focus, then Install and its Confirm,
// each through the delay check. No box is open before the pick, so the one read is this pick's. Class 4 is ticked by
// hand. Before the Confirm nothing is installed and nothing says so (sealed F3)
async function installZip(instance: Instance, trusted: Page, ids: readonly string[]): Promise<void> {
  expect(await installOf(trusted).count(), 'an install box open before the pick').toBe(0)
  await instance.picker(instance.zip, { focusTrusted: true })
  await pressLive(instance, fromZip(trusted))
  const install = firstSeen(installOf(trusted))
  await drawn(installOf(trusted), 'the plugins found in the zip')
  await install.seen()
  await tickClass4(trusted, tick => pressLive(instance, tick))
  const before = await pluginFolders(instance)
  const confirm = firstSeen(confirmOf(trusted).first())
  await throughDelay(instance, installOf(trusted), { event: 'security.request', kind: 'plugin.install' }, confirm.seen, 'the install\'s Install', { drawnDisabled: install.disabled() }, false)
  const drawnDisabled = confirm.disabled()
  // Read for a while, as the request's answer can come after its Confirm is drawn
  for (const ends = Date.now() + 600; Date.now() < ends; await new Promise(resolve => setTimeout(resolve, 50))) {
    expect(await trusted.getByText(/^Installed /).count(), `the trusted window says Installed while the Confirm waits: ${await shown(trusted)}`).toBe(0)
  }
  expect(await pluginFolders(instance)).toEqual(before)
  const installed = async () => await confirmOf(trusted).count() === 0 && (await pluginFolders(instance)).filter(id => ids.includes(id)).length === ids.length
  await throughDelay(instance, confirmOf(trusted).first(), { event: 'security.confirm', kind: 'plugin.install' }, installed, 'the install\'s Confirm', { drawnDisabled })
  // Drawn above the tabs in a line a screen reader hears
  await until(async () => await trusted.locator('.note[aria-live="polite"]', { hasText: /^Installed / }).count() === 1, 'the plugins said to be installed')
}

describe('first run and plugins on the driven build', () => {
  it('picks the notes folder and installs the zip through the startup flow, each Confirm counting only after its delay (D-768)', async context => {
    const instance = await start(context, { profile: profiles.shipped, route: 'install', firstRun: true, notes })
    const editor = await instance.editor()
    const trusted = await instance.trusted()
    await until(async () => await trusted.getByRole('region', { name: 'Get started with hetu' }).count() === 1, 'the startup flow', WINDOW_PAINTED)
    expect(await editor.getByText(NO_FOLDER).count(), 'the editor saying no folder is picked').toBe(1)
    await agree(instance)

    // Next is held until a folder is confirmed
    const next = trusted.getByRole('button', { name: 'Next' })
    expect(await next.getAttribute('aria-disabled')).toBe('true')
    expect(await trusted.getByText('Pick a folder and confirm it to go on', { exact: true }).count()).toBe(1)

    // The picker's close gives the trusted window focus, which restarts its delay as the Confirm is asked for (W2)
    await instance.picker(instance.notes, { focusTrusted: true })
    await pressLive(instance, trusted.getByRole('button', { name: 'Pick a folder' }))
    const picked = async () => (await new StateStore(instance.data).load()).state.luoshu?.folder === instance.notes
    await throughDelay(instance, confirmOf(trusted), { event: 'security.confirm', kind: 'luoshu.pick' }, picked, 'the folder\'s Confirm')
    await until(async () => await trusted.getByRole('button', { name: 'Pick the notes folder (done)' }).count() === 1, 'the step marked done')
    await until(async () => await editor.getByText(NO_FOLDER).count() === 0, 'the editor no longer saying no folder is picked')
    await agree(instance)

    expect(await trusted.getByText('Pick a folder and confirm it to go on', { exact: true }).count()).toBe(0)
    await pressLive(instance, next)
    await installZip(instance, trusted, instance.ids)
    expect(await pluginFolders(instance)).toEqual([...instance.ids].sort())
    const agreed = await agree(instance, { landed: state => state.files?.rows?.map(row => row.path).join() === 'a.md' })
    expect(agreed.tabs.map(tab => tab.text)).toContain('links · Links')
    const record = await instance.quit()
    expect(record.harness.filter(step => step !== EMITTED_SHOW)).toEqual([PICKER_FOCUS, EMITTED_FOCUS, PICKER_FOCUS, EMITTED_FOCUS])
    expect(record.plugins.folders).toEqual(record.plugins.ids)
  })

  // With Confirms off the pick applies at once, so it has no Confirm to wait out the delay the picker's close restarts
  // and a second ask from the page would be refused inside it (W2)
  it('picks the notes folder with Confirms turned off in the startup flow, the pick applying at once', async context => {
    const instance = await start(context, { profile: profiles.shipped, route: 'install', firstRun: true, notes })
    const editor = await instance.editor()
    const trusted = await instance.trusted()
    await until(async () => await trusted.getByRole('region', { name: 'Get started with hetu' }).count() === 1, 'the startup flow', WINDOW_PAINTED)
    const stored = async () => (await new StateStore(instance.data).load()).state

    // Turned off as a person does, on the Switches tab, which takes its own Confirm
    await pressLive(instance, trusted.getByRole('tab', { name: /^Switches/ }))
    await pressLive(instance, trusted.locator('summary', { hasText: 'Advanced' }))
    await pressLive(instance, switchOf(trusted, 'Ask for a Confirm in this window'))
    const off = async () => (await stored()).switches.confirmOff
    await throughDelay(instance, confirmOf(trusted), { event: 'security.confirm', kind: 'confirmOff' }, off, 'the Confirm of turning Confirms off')

    await pressLive(instance, trusted.getByRole('tab', { name: /^Get started/ }))
    await instance.picker(instance.notes, { focusTrusted: true })
    await pressLive(instance, trusted.getByRole('button', { name: 'Pick a folder' }))
    const picked = async () => (await stored()).luoshu?.folder === instance.notes
    const refusal = async () => {
      const text = await trusted.locator('body').innerText()
      return [TOO_SOON, REQUEST_REFUSED].find(words => text.includes(words)) ?? null
    }
    await until(async () => await picked() || await refusal() !== null, 'the folder picked or a refusal in the trusted window')
    expect(await refusal(), 'the refusal of the pick that followed the folder dialog').toBeNull()
    // Recorded as applied by Confirm-off, so no Confirm was pressed for it
    const confirms = async () => (await logged(instance.data) as (Logged & { by?: string })[])
      .filter(record => record.event === 'security.confirm' && record.kind === 'luoshu.pick').map(record => record.by)
    await until(async () => (await confirms()).length > 0, 'the pick recorded', CORE_ANSWER)
    expect(await confirms()).toEqual(['confirm-off'])
    await until(async () => await trusted.getByRole('button', { name: 'Pick the notes folder (done)' }).count() === 1, 'the step marked done')
    await until(async () => await editor.getByText(NO_FOLDER).count() === 0, 'the editor no longer saying no folder is picked')

    const next = trusted.getByRole('button', { name: 'Next' })
    await until(async () => await next.getAttribute('aria-disabled') !== 'true', 'Next let go')
    await pressLive(instance, next)
    await drawn(fromZip(trusted), 'the install step')
    await agree(instance)
    await instance.quit()
  })

  // The note where the press was made is not read aloud, so the status line a screen reader reads holds its words once
  it('says a broken zip is no zip, once (T-56), then leaves out every plugin of the same zip, installed at its version', async context => {
    const instance = await start(context, { profile: pair, route: 'install', notes })
    const trusted = await instance.trusted()
    await pluginsTab(instance, trusted)
    const broken = path.join(instance.folder, 'broken.zip')
    await writeFile(broken, 'not a zip\n')
    await instance.picker(broken, { focusTrusted: true })
    await openInstall(trusted)
    await pressLive(instance, fromZip(trusted))
    // The note where the press was made and the status line, each read as its own element. The note is drawn under its
    // REFUSED with a Dismiss but is not live, so the status line, which says the word too, is the one a screen reader reads
    const places = () => trusted.evaluate(([word, words]) => [...document.querySelectorAll('p.note, [role=status]')]
      .filter(element => (element.getAttribute('role') === 'status' ? element.textContent === `${word} ${words}` : element.textContent?.includes(words) === true))
      .map(element => (element.getAttribute('role') === 'status' ? 'status line' : element.hasAttribute('aria-live') ? 'live note' : 'note')),
    [installProblemDenials.invalid, installProblemWords.invalid] as const)
    await until(async () => (await places()).length > 1, 'the broken zip\'s words')
    expect(await places(), 'T-56: the broken zip\'s words, read aloud once').toEqual(['note', 'status line'])
    expect(await installOf(trusted).count()).toBe(0)
    expect(await pluginFolders(instance)).toEqual(['file-explorer', 'links'])

    // The same zip over the installed plugins: each is named as left out, Install isn't offered, and both go on running
    await instance.picker(instance.zip, { focusTrusted: true })
    await openInstall(trusted)
    await pressLive(instance, fromZip(trusted))
    const box = trusted.locator('section.installing')
    await drawn(box.getByRole('heading', { name: 'Nothing to install' }), 'nothing to install from the same zip')
    const said = await box.innerText()
    for (const id of instance.ids) expect(said).toMatch(new RegExp(`\\b${id} \\d+\\.\\d+\\.\\d+`))
    expect(await installOf(trusted).count()).toBe(0)
    const cancel = box.getByRole('button', { name: 'Cancel', exact: true })
    await until(() => cancel.isEnabled(), 'Cancel let go by the page')
    await pressLive(instance, cancel)
    await until(async () => await box.count() === 0, 'the box gone after Cancel')
    expect(await pluginFolders(instance)).toEqual(['file-explorer', 'links'])
    const editor = await instance.editor()
    await until(async () => await (await explorer(editor)).getByRole('treeitem', { name: 'a', exact: true }).count() === 1, 'the explorer listing a')
    const agreed = await agree(instance, { landed: state => state.files?.rows?.length === 1 })
    expect(agreed.tabs.map(tab => tab.text)).toContain('links · Links')
    await instance.quit()
  })

  // The trusted window draws itself whole on each change, twice about 100 ms after an install as its plugins start, so
  // a redraw between the click's hit check and its press took the press from the target T-50's journey pressed. A
  // press waits until the window has stopped redrawing. The redraws here replace the whole root for 800 ms after the
  // window's delay ran out, as the page's draw replaces it
  it('presses a trusted window control only once the window has stopped redrawing', async context => {
    const instance = await start(context, { profile: pair, route: 'install', notes })
    const trusted = await instance.trusted()
    await live(trusted.getByRole('tab', { name: /^Plugins/ }))
    const ends = await trusted.evaluate(() => {
      const root = document.getElementById('root')!
      // A redraw every 20 ms for 800 ms, the span of a press that lands in a draw. It is the test's input, not a wait
      const until = Date.now() + 800
      // The redraw is the test's input, a draw landing under the press, so its 20 ms is a rate and not a wait
      const timer = setInterval(() => {
        if (Date.now() > until) clearInterval(timer)
        else root.replaceChildren(...[...root.children].map(child => child.cloneNode(true)))
      }, 20)
      return until
    })
    await pressLive(instance, trusted.getByRole('tab', { name: /^Plugins/ }))
    expect(Date.now()).toBeGreaterThan(ends)
    await instance.quit()
  })

  // A press of the Plugins tab made again after a redraw took the first is recorded, so a page that redraws under every
  // press shows in the run record instead of passing quietly. The tab is replaced on the press's mouse move by a copy
  // that hands its click to the tab, as a redraw does with the page's own handler
  it('records the Plugins tab pressed again after a redraw took the first press', async context => {
    const instance = await start(context, { profile: pair, route: 'install', notes })
    const trusted = await instance.trusted()
    await trusted.evaluate(() => {
      // The tab found at the move, as the window redraws itself while its plugins start
      window.addEventListener('mousemove', () => {
        const tab = [...document.querySelectorAll<HTMLElement>('[role=tab]')].find(each => /^Plugins/.test(each.textContent ?? ''))!
        const copy = tab.cloneNode(true) as HTMLElement
        // The tab is back in the page for the click, as a click on an element out of it reaches no handler of the page's.
        // It stays from the press made again on
        let pressed = false
        copy.addEventListener('click', () => {
          copy.replaceWith(tab)
          tab.click()
          if (!pressed) tab.replaceWith(copy)
          pressed = true
        })
        tab.replaceWith(copy)
      }, { capture: true, once: true })
    })
    await pluginsTab(instance, trusted)
    const record = await instance.quit()
    expect(record.harness.filter(step => step.startsWith(PRESSED_AGAIN))).toEqual([`${PRESSED_AGAIN}the target left the page under the press, as a redraw replaces it: the press went to what took its place, the target got 0 pointerdown and 0 pointerup`])
  })

  // The folder is still there while the plugin stops, which once read as a plugin found as new
  it('removes a plugin after its Confirm and raises no "New plugin found" for it (T-50)', async context => {
    const instance = await start(context, { profile: pair, route: 'install', notes })
    const editor = await instance.editor()
    const trusted = await instance.trusted()
    await pluginsTab(instance, trusted)
    const row = await openRow(instance, trusted, 'folder:links')
    // The removal's own Confirm, noted in the page from before Remove is pressed as it is drawn and let go
    const removal = 'Remove links with its code, storage and cache'
    const drawing = await pressDrawing(instance, row.getByRole('button', { name: 'Remove links', exact: true }), removal, 'the removal\'s Confirm')
    const gone = async () => !(await pluginFolders(instance)).includes('links')
    await throughDelay(instance, requestConfirm(trusted, removal), { event: 'security.confirm', kind: 'plugin.remove', target: 'links' }, gone, 'the removal\'s Confirm', drawing)
    expect(await pluginFolders(instance)).toEqual(['file-explorer'])
    await agree(instance, { landed: state => !state.drawer.some(view => view.owner === 'links') })
    expect(await editor.getByRole('button', { name: notice('plugin.approve', 'links') }).count()).toBe(0)
    expect(await counted(instance.data, { event: 'security.request', kind: 'plugin.approve', target: 'links' })).toBe(0)
    await instance.quit()
  })

  // A Confirm counts only with a press main let through just before. Enter on it acts as it is let go
  it('takes no Confirm a script sends, then takes Enter on it (D-768)', async context => {
    const instance = await start(context, { profile: pair, route: 'install', notes })
    const trusted = await instance.trusted()
    await pluginsTab(instance, trusted)
    const row = await openRow(instance, trusted, 'folder:links')
    await pressLive(instance, row.getByRole('button', { name: 'Remove links', exact: true }))
    const confirm = trusted.locator('section.request', { hasText: 'Remove links with its code, storage and cache' }).getByRole('button', { name: 'Confirm', exact: true })
    await drawn(confirm, 'the removal’s Confirm')
    await until(async () => await confirm.isEnabled(), 'the removal’s Confirm let go by the page')
    const records = { event: 'security.confirm', kind: 'plugin.remove', target: 'links' }
    await confirm.evaluate(button => (button as HTMLButtonElement).click())
    await until(async () => (await trusted.locator('body').innerText()).includes('no click or key press came with it'), 'the page saying no press came with the Confirm')
    expect(await counted(instance.data, records), 'a script’s Confirm logged').toBe(0)
    expect(await pluginFolders(instance)).toContain('links')

    // The refusal greyed it until main counted anew
    await settled(trusted)
    await live(confirm)
    await confirm.focus()
    await instance.press(trusted, 'Enter')
    await until(async () => !(await pluginFolders(instance)).includes('links'), 'links removed by Enter on its Confirm')
    await until(async () => await counted(instance.data, records) === 1, 'the Confirm logged once', CORE_ANSWER)
    await instance.quit()
  })

  // The explorer's first rename asks in the trusted window and writes nothing before the Confirm. After it the rename
  // is not retried (T-22, a question for Han), so it is made again and lands
  it('asks for the first write\'s Confirm on the explorer\'s first rename, writing nothing before it', async context => {
    const instance = await start(context, { profile: { name: 'explorer', plugins: ['file-explorer'] }, route: 'install', notes })
    const editor = await instance.editor()
    const trusted = await instance.trusted()
    const files = await explorer(editor)
    await until(async () => await files.getByRole('treeitem', { name: 'a', exact: true }).count() === 1, 'the a row')
    await instance.click(files.getByRole('treeitem', { name: 'a', exact: true }))
    await instance.click(files.getByRole('button', { name: 'Rename' }))
    await until(async () => await files.getByRole('textbox').isVisible(), 'the rename box')
    expect(await instance.frameKeys(['Backspace', 'b', 'Enter'], 30)).toEqual([])
    const asked = { event: 'security.request', kind: 'item.on', target: 'file-explorer' }
    await until(async () => await counted(instance.data, asked) === 1, 'the rename\'s write asking for its Confirm')
    expect((await stat(path.join(instance.notes, 'a.md'))).isFile()).toBe(true)
    await agree(instance, { landed: state => state.disk.files.join() === 'a.md' })

    const firstUse = editor.getByRole('button', { name: notice('item.on', 'file-explorer') })
    await drawn(firstUse, 'the first-use notice')
    // The notice opens the trusted window only once it has been on screen for FIRST_IN_LINE_MS, counted from when it was seen
    const seenAt = Date.now()
    await until(() => Date.now() - seenAt > FIRST_IN_LINE_MS + 100, 'the notice\'s delay')
    await instance.click(firstUse).catch((err: unknown) => {
      throw err instanceof Dropped ? new Error('main dropped the press on the editor\'s notice, which has no delay') : err
    })
    const confirm = trusted.locator('section.request', { hasText: 'Let file-explorer create, change, move and delete all your notes' }).getByRole('button', { name: 'Confirm', exact: true })
    const on = async () => await counted(instance.data, { event: 'security.applied', kind: 'item.on', target: 'file-explorer' }) === 1
    await throughDelay(instance, confirm, { event: 'security.confirm', kind: 'item.on', target: 'file-explorer' }, on, 'the first write\'s Confirm', false)
    expect((await readdir(instance.notes)).sort(), 'T-22: the write is not retried after its Confirm, a question for Han').toEqual(['a.md'])

    // The refused box stays open with its words, so Enter in it again is the person's retry
    expect(await files.getByRole('textbox').inputValue()).toBe('b')
    await instance.click(files.getByRole('textbox'))
    expect(await instance.frameKeys(['Enter'])).toEqual([])
    await agree(instance, { landed: state => state.disk.files.join() === 'b.md' && state.files?.rows?.map(row => row.path).join() === 'b.md' })
    await instance.quit()
  })

  // D-763: the door's port and pipe are fixed, so its profile runs one instance at a time
  it('opens the door while mcp holds it and closes it when mcp is switched off and at the quit', async context => {
    const instance = await start(context, { profile: profiles.door, route: 'install', notes })
    // Node's own request, which sends the Host header as given
    const door = (host = '127.0.0.1:4747') => new Promise<number | string>(resolve => {
      const asked = request({ host: '127.0.0.1', port: 4747, path: '/mcp', method: 'POST', headers: { host, 'content-type': 'application/json' } }, answer => {
        answer.resume()
        resolve(answer.statusCode ?? 'no status')
      })
      asked.on('error', (err: NodeJS.ErrnoException) => resolve(err.code ?? 'failed'))
      asked.setTimeout(CORE_ANSWER, () => {
        resolve('timed out')
        asked.destroy()
      })
      asked.end('{}')
    })
    await until(async () => await door() === 401, 'the door answering', SETTLED)
    expect(await door('localhost:4747')).toBe(403)
    const pipe = pipeName(process.platform, userInfo().username)
    // A named pipe on Windows, where stat knows no sockets, so it is looked for in the list of pipes
    const windows = process.platform === 'win32'
    const piped = async () => (windows ? (await readdir('\\\\.\\pipe\\')).includes(path.win32.basename(pipe)) : await lstat(pipe).then(found => found.isSocket(), () => false))
    expect(await piped()).toBe(true)
    // The listener is this instance's, a process under its main
    const main = instance.app.process().pid!
    const parents = async (pid: number): Promise<number[]> => (pid <= 1 ? [] : pid === main ? [pid] : [pid, ...await parents(await parentOf(pid))])
    expect(await parents(await listenerOn(4747))).toContain(main)
    await agree(instance)

    const trusted = await instance.trusted()
    await pluginsTab(instance, trusted)
    await pressLive(instance, switchOf(rowOf(trusted, 'folder:mcp'), 'mcp'))
    await until(async () => await door() === 'ECONNREFUSED', 'the door closed with mcp switched off', SETTLED)
    await agree(instance)
    const record = await instance.quit()
    expect(record).toMatchObject({ serial: true, exitCode: 0 })
    expect(await door()).toBe('ECONNREFUSED')
    // The socket goes with the door. Its folder stays: the pipe keeps one folder of the user's own, 0700, and checks it
    // is that at each start, so a folder another user made first refuses the door
    expect(await piped()).toBe(false)
    if (!windows) {
      expect(await lstat(pipe).then(() => 'there', () => 'gone')).toBe('gone')
      expect((await stat(path.dirname(pipe))).mode & 0o777).toBe(0o700)
    }
  })
})
