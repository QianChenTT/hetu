import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { LOOKING } from '../../frontend/trusted/startup.ts'
import { openTrusted } from '../drive.ts'
import { openInstall, rowOf, switchOf } from '../trusted-rows.ts'
import { installDoor, sdk } from './door-driver.ts'
import { cleanup, editorPage, launch, logged, pageAt, setUp, temp, until } from './helpers.ts'

// The trusted window opened while the start still waits for the door, so before the plugin folder is scanned (EP-23.57)

afterEach(cleanup)

// A door that says ready once the file is there
const waitingDoor = (go: string) => `
import { existsSync } from 'node:fs'
import { definePlugin } from '${sdk}'
export default definePlugin({
  async start() {
    while (!existsSync(${JSON.stringify(go)})) await new Promise(resolve => setTimeout(resolve, 20))
  },
})
`
const form = (page: Page) => page.locator('.plugins input[data-key="link:list"]')
const fold = (page: Page) => page.getByRole('button', { name: 'Install a plugin', exact: true })
const line = (page: Page, words: string) => page.getByText(words, { exact: true })

describe('the trusted window before the plugin folder is scanned', () => {
  it.each([true, false])('says hetu is still looking until the scan, then what it found, a plugin installed: %s', async installed => {
    const dataDir = await temp()
    const store = new StateStore(dataDir)
    await store.writeSwitches(defaultSwitches())
    await store.writeLuoshu({ folder: await temp() })
    if (installed) await setUp(dataDir)
    const go = path.join(dataDir, 'go')
    const app = await launch(dataDir, { HETU_INSTALL_DIR: await installDoor(waitingDoor(go), ['node:fs']), HETU_NO_RELAUNCH: '1' })
    const editor = await editorPage(app)
    await openTrusted(editor)
    const page = await pageAt(app, 'hetu://trusted/')
    await until(async () => await page.locator('#panel > *').count() > 0)
    const early = async () => [await line(page, LOOKING).count(), await line(page, 'No plugin is installed yet').count(), await form(page).count(), await fold(page).count()]
    expect(await early()).toEqual([1, 0, 0, 0])
    // A switch that is no plugin's works meanwhile
    await page.getByRole('tab', { name: 'Switches' }).click()
    await page.locator('summary').first().click()
    await switchOf(page, 'Check plugin files').click()
    await until(async () => await page.locator('section.request').getByRole('button', { name: 'Cancel', exact: true }).count() === 1)
    await page.locator('section.request').getByRole('button', { name: 'Cancel', exact: true }).click()
    await until(async () => await page.locator('section.request').count() === 0)
    // So does the switch of a part of hetu
    await rowOf(page, 'core:heartbeat').locator('.entry-head button[role=switch]').click()
    await until(async () => await page.locator('section.request').getByRole('button', { name: 'Confirm', exact: true }).isEnabled().catch(() => false))
    await page.locator('section.request').getByRole('button', { name: 'Confirm', exact: true }).click()
    await until(async () => (await store.load()).state.switches.off.includes('heartbeat'))
    await page.getByRole('tab', { name: 'Plugins' }).click()
    expect(await early()).toEqual([1, 0, 0, 0])
    expect(await page.getByRole('button', { name: 'Quit', exact: true }).count()).toBe(1)
    expect((await logged(dataDir, 'core.ready'))).toBeFalsy()
    await writeFile(go, '')
    await until(async () => await line(page, LOOKING).count() === 0)
    expect(await rowOf(page, 'folder:quiet').count()).toBe(installed ? 1 : 0)
    expect(await line(page, 'No plugin is installed yet').count()).toBe(installed ? 0 : 1)
    await openInstall(page)
    await until(async () => await form(page).count() === 1)
  })
})
