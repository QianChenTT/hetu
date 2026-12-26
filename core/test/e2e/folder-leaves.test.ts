import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { defaultSwitches, StateStore } from '../../backend/boot/state.ts'
import { DRAFT_GRACE_CAP_MS } from '../../backend/runtime/quit.ts'
import { isKeptDraft } from '../draft-files.ts'
import { openTrusted, stubPicker } from '../drive.ts'
import { FIRST_IN_LINE_WAIT } from '../waits.ts'
import { cleanup, editorPage, launch, logged, openByHand, pageAt, slowWrites, temp, tick, until, visibleWindows, writeOpener } from './helpers.ts'

afterEach(cleanup)

// Work is picked and School is not. Each holds todo.md with the same bytes, as a copied folder does, so the version a
// late save names fits the wrong one too
const SAME = 'the same bytes in both'
const TYPED = ' typed in Work'

async function started() {
  const base = await temp()
  const [work, school] = [path.join(base, 'Work'), path.join(base, 'School')] as const
  for (const folder of [work, school]) {
    await mkdir(folder)
    await writeFile(path.join(folder, 'todo.md'), SAME)
  }
  const dataDir = await temp()
  const store = new StateStore(dataDir)
  await store.writeSwitches(defaultSwitches())
  await store.writeLuoshu({ folder: work })
  await writeOpener(dataDir)
  const app = await launch(dataDir)
  const editor = await editorPage(app)
  await until(() => logged(dataDir, 'core.ready'))
  await openByHand(editor, 'todo.md')
  await editor.locator('.editor:not([hidden]) .cm-content').click()
  await editor.keyboard.press('ControlOrMeta+End')
  await editor.keyboard.type(TYPED)
  await until(async () => (await title(editor)) === 'todo.md (unsaved)')
  const text = (folder: string) => readFile(path.join(folder, 'todo.md'), 'utf8')
  // The texts of the drafts the editor window keeps
  const drafts = async () => {
    const dir = path.join(dataDir, 'storage', 'window.editor')
    const lines = await Promise.all((await readdir(dir).catch(() => [])).filter(isKeptDraft).map(name => readFile(path.join(dir, name), 'utf8').catch(() => '{}')))
    return lines.map(line => (JSON.parse(line.split('\n')[0]!) as { value?: { text?: string } }).value?.text)
  }
  return { app, editor, dataDir, work, school, text, drafts }
}

const title = (editor: Page) => editor.locator('#title').innerText()
const tabs = (editor: Page) => editor.locator('[data-hetu-tab^="n"]').count()
const shown = (editor: Page) => editor.locator('.editor:not([hidden]) .cm-content').innerText()

// Another folder picked in the trusted window and confirmed, as the human does. Ends with the press on Confirm
async function pick(app: ElectronApplication, editor: Page, folder: string): Promise<Page> {
  await stubPicker(app, folder)
  await tick(FIRST_IN_LINE_WAIT)
  await openTrusted(editor)
  const trusted = await pageAt(app, 'hetu://trusted/')
  await until(async () => (await visibleWindows(app)).includes('hetu://trusted/'))
  await tick(FIRST_IN_LINE_WAIT)
  await trusted.getByRole('tab', { name: 'Notes folder', exact: true }).click()
  await trusted.locator('section.luoshu').getByRole('button', { name: 'Pick another folder' }).click()
  await until(async () => (await trusted.locator('#root').innerText()).includes(`Use "${folder}" as the notes folder`), `the page to offer "${folder}" as the notes folder`)
  await tick(FIRST_IN_LINE_WAIT)
  await trusted.getByRole('button', { name: 'Confirm' }).click()
  return trusted
}
const picked = (trusted: Page, folder: string) => until(async () => (await trusted.locator('section.luoshu .label').allInnerTexts()).includes(folder), DRAFT_GRACE_CAP_MS * 3, `${folder} to be the folder picked`)

describe('the open notes as another notes folder is picked', () => {
  it('are saved in the folder before and closed, and the same path opens as the note of the one picked', async () => {
    const { app, editor, work, school, text, drafts } = await started()
    await picked(await pick(app, editor, school), school)
    expect([await text(work), await text(school)]).toEqual([`${SAME}${TYPED}`, SAME])
    await until(async () => (await tabs(editor)) === 0 && (await title(editor)) === 'No note open')
    expect(await drafts()).toEqual([])
    await openByHand(editor, 'todo.md')
    expect(await shown(editor)).toBe(SAME)
  })

  it('with a save slower than the wait reach the folder picked by no late save, the text never lost', async () => {
    const { app, editor, work, school, text, drafts } = await started()
    // The save begins before the clicks of the pick, which take a few seconds of it, and has to outlast the wait after them
    const slow = DRAFT_GRACE_CAP_MS * 3
    await slowWrites(app, work, slow)
    // Two by hand, the second one waiting for the first
    await editor.keyboard.press('ControlOrMeta+s')
    await editor.keyboard.press('ControlOrMeta+s')
    await picked(await pick(app, editor, school), school)
    await until(async () => (await tabs(editor)) === 0, slow * 2, 'the tab of the folder before to close')
    // The save already begun as the folder went may still end in the folder it was made for
    expect([await text(work), ...await drafts()]).toContain(`${SAME}${TYPED}`)
    expect(await text(school)).toBe(SAME)
    await openByHand(editor, 'todo.md')
    expect(await shown(editor)).toBe(SAME)
    // One more held write would have ended by then
    await tick(slow)
    expect(await text(school)).toBe(SAME)
  })

  // The note changed outside hetu, so the save as the folder goes is refused and the text stays a draft
  it('leave a text that couldn\'t be saved as a draft of their own folder, offered on the way back and not in the one picked', async () => {
    const { app, editor, work, school, text, drafts } = await started()
    await until(async () => (await drafts()).includes(`${SAME}${TYPED}`))
    await writeFile(path.join(work, 'todo.md'), 'changed outside')
    await picked(await pick(app, editor, school), school)
    await until(async () => (await tabs(editor)) === 0 && (await title(editor)) === 'No note open')
    expect(await drafts()).toEqual([`${SAME}${TYPED}`])
    await openByHand(editor, 'todo.md')
    expect([await shown(editor), await editor.locator('#note-bar').isVisible()]).toEqual([SAME, false])
    await picked(await pick(app, editor, work), work)
    await until(async () => (await title(editor)) === 'todo.md')
    const bar = editor.locator('#note-bar')
    await until(async () => (await bar.innerText()).includes('A draft of this note from'))
    await bar.getByRole('button', { name: 'Restore' }).click()
    await until(async () => (await shown(editor)) === `${SAME}${TYPED}`)
    await editor.keyboard.press('ControlOrMeta+s')
    await until(async () => (await text(work)) === `${SAME}${TYPED}`)
    expect(await text(school)).toBe(SAME)
    await until(async () => (await drafts()).length === 0)
  })

  it('stay closed when the page loads again in the middle of the wait', async () => {
    const { app, editor, work, school, text, drafts } = await started()
    await until(async () => (await drafts()).includes(`${SAME}${TYPED}`))
    await slowWrites(app, work, DRAFT_GRACE_CAP_MS + 1500)
    const trusted = await pick(app, editor, school)
    await editor.reload()
    await picked(trusted, school)
    await until(async () => (await editor.locator('#editors').getByRole('button', { name: 'todo.md', exact: true }).count()) === 1)
    expect([await tabs(editor), await text(school)]).toEqual([0, SAME])
    expect([await text(work), ...await drafts()]).toContain(`${SAME}${TYPED}`)
  })
})
