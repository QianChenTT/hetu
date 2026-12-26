// Open notes that leave their path, renamed or deleted from Files, their text saved by a quit and a draft across a crash,
// on the driven build with the shipped plugins and the seed's notes. Every click and key through main's input route, agree after every step and
// one pinned row to an it, named in its message
import { readdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { start, until, type Instance } from '../instance.ts'
import { binned, current, currentTab, deleteInFiles, drafts, draftsLeft, enterNotePath, GONE_BAR, note, noteTabs, openFromFiles, quitWithKeys, renameInFiles, shownNote, step, typeInNote } from './steps.ts'

const MOVED_5 = 'Inbox/Inbox note 05 moved'

// hetu ends as a crash ends it, with no quit to save anything, so the drafts are what it kept while it ran. Main by its
// own pid, since Playwright can hold a shell's
async function crashed(instance: Instance): Promise<void> {
  process.kill(await instance.app.evaluate(() => process.pid), 'SIGKILL')
  await instance.ended()
  await instance.quit()
}

// A new note at the path of the one deleted, opened in a tab of its own
async function makeAgain(instance: Instance, editor: Page, made: string): Promise<void> {
  await enterNotePath(instance, editor, 'New note', made.slice(0, -3))
  await step(instance, state => state.disk.files.includes(made) && currentTab(state) === made)
}

describe('an open note leaving its path on the driven build', () => {
  // The tab follows the note and its draft goes with it. The old path is never written again
  it('renames an open note with unsaved text, keeps the text and never writes the old path again', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(5))
    await typeInNote(instance, editor, 'DRAFT2 ')
    const renamed = await renameInFiles(instance, editor, MOVED_5)
    expect(renamed.files?.rows?.map(row => row.path)).toContain(`${MOVED_5}.md`)
    expect(renamed.disk.files).not.toContain(note(5))
    expect(current(renamed)?.text).toContain('DRAFT2 ')
    await until(async () => (await drafts(instance)).some(kept => kept.text.includes('DRAFT2 ')), 'a draft holding the unsaved text')

    // The save lands at the new path and never brings the old one back
    const keptAt = Math.max(...(await drafts(instance)).map(kept => kept.at))
    await instance.click(shownNote(editor))
    await instance.press(editor, 'Mod+S')
    const moved = path.join(instance.notes, `${MOVED_5}.md`)
    await until(async () => (await drafts(instance)).some(kept => kept.at > keptAt)
      || (await readFile(moved, 'utf8')).includes('DRAFT2 '), 'the save to land')
    const saved = await step(instance, () => true)
    expect(saved.disk.files).not.toContain(note(5))

    expect(noteTabs(saved).map(tab => tab.text)).toEqual([`${MOVED_5}.md`])
    expect(await readFile(moved, 'utf8')).toContain('DRAFT2 ')
    expect((await draftsLeft(instance)).filter(kept => kept.path === note(5) && kept.text.includes('DRAFT2 '))).toEqual([])
    await instance.quit()
  })

  // A tab left saying saved on a path with no file and nothing said is what agree catches (X13)
  it('renames a saved open note', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(6))
    const renamed = await renameInFiles(instance, editor, 'Inbox/Inbox note 06 moved')
    expect(renamed.disk.files).not.toContain(note(6))
    expect(noteTabs(renamed)).toHaveLength(1)
    expect(currentTab(renamed)).toBe('Inbox/Inbox note 06 moved.md')
    expect(renamed.noteBar).toBeNull()
    await instance.quit()
  })

  it('saves the unsaved text of a renamed note at its new path with ⌘Q, and offers nothing after', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(5))
    await typeInNote(instance, editor, 'SAVED2 ')
    await renameInFiles(instance, editor, MOVED_5)
    expect((await quitWithKeys(instance, editor)).exitCode).toBe(0)
    expect(await readFile(path.join(instance.notes, `${MOVED_5}.md`), 'utf8')).toContain('SAVED2 ')

    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    const opened = await openFromFiles(again, reopened, `${MOVED_5}.md`)
    expect(opened.noteBar).toBeNull()
    expect(current(opened)?.text).toContain('SAVED2 ')
    expect(opened.disk.files).not.toContain(note(5))
    expect(await draftsLeft(again)).toEqual([])
    await again.quit()
  })

  it('offers the draft at a renamed note\'s new path after a crash (T-2)', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(5))
    await typeInNote(instance, editor, 'LOST2 ')
    await renameInFiles(instance, editor, MOVED_5)
    await until(async () => (await drafts(instance)).some(kept => kept.path === `${MOVED_5}.md` && kept.text.includes('LOST2 ')), 'the draft at the new path')
    await crashed(instance)

    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    const opened = await openFromFiles(again, reopened, `${MOVED_5}.md`)
    expect(opened.noteBar).toContain('A draft of this note')
    expect(current(opened)?.text).not.toContain('LOST2 ')
    const holding = (await drafts(again)).filter(kept => kept.text.includes('LOST2 '))
    expect(holding.map(kept => kept.path)).toEqual([`${MOVED_5}.md`])
    await again.quit()
  })

  // Known red on macOS since 2026-12-03: the Files row of the note is not scrolled into view within 10 s on some runs, last seen 2026-12-03. Fixed in the batch round for macOS reds, not per PR (EP-28.25)
  it('deletes an open note from Files into the bin', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    const bin = await binned(instance)
    await openFromFiles(instance, editor, note(7))
    const deleted = await deleteInFiles(instance, editor, note(7))
    expect(deleted.files?.rows?.map(row => row.path)).not.toContain(note(7))
    expect(await readdir(bin)).toEqual(['Inbox note 07.md'])
    // PINNED (T-7): the tab stays open on the deleted path, the note bar saying so
    expect(currentTab(deleted), 'T-7').toBe(note(7))
    expect(deleted.noteBar, 'T-7').toContain(GONE_BAR)
    await instance.quit()
  })

  it('saves the unsaved text of a note with ⌘Q, and opens no tab and offers nothing at the next start', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(4))
    const typed = await typeInNote(instance, editor, 'SAVED1 ')
    const text = current(typed)!.text!
    expect((await quitWithKeys(instance, editor)).exitCode).toBe(0)
    expect(await readFile(path.join(instance.notes, note(4)), 'utf8')).toBe(text)
    expect(await draftsLeft(instance)).toEqual([])

    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    expect(noteTabs(await step(again, () => true))).toEqual([])
    const opened = await openFromFiles(again, reopened, note(4))
    expect(opened.noteBar).toBeNull()
    expect(opened.title).toBe(note(4))
    expect(current(opened)?.text).toBe(text)
    await again.quit()
  })

  it('offers the unsaved text of a note as a draft after a crash and restores it', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(4))
    const typed = await typeInNote(instance, editor, 'KEPT1 ')
    const text = current(typed)!.text!
    await until(async () => (await drafts(instance)).some(kept => kept.path === note(4) && kept.text === text), 'the draft to hold the text')
    await crashed(instance)

    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    await openFromFiles(again, reopened, note(4))
    const offered = await step(again, state => state.noteBar !== null)
    expect(offered.noteBar).toContain('A draft of this note')
    expect(offered.title).toBe(note(4))
    await again.click(reopened.getByRole('button', { name: 'Restore', exact: true }))
    const restored = await step(again, state => current(state)?.text === text)
    expect(restored.title).toBe(`${note(4)} (unsaved)`)
    await again.quit()
  })

  it('opens the note holding a draft at the next start with no click, the draft offered, and saves it once restored', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(4))
    const typed = await typeInNote(instance, editor, 'KEPT2 ')
    const text = current(typed)!.text!
    await until(async () => (await drafts(instance)).some(kept => kept.path === note(4) && kept.text === text), 'the draft to hold the text')
    await crashed(instance)

    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    const offered = await step(again, state => currentTab(state) === note(4) && state.noteBar !== null)
    expect(noteTabs(offered).map(tab => tab.text)).toEqual([note(4)])
    expect(offered.noteBar).toContain('A draft of this note')
    expect(current(offered)).toMatchObject({ focused: false })
    expect(current(offered)?.text).not.toContain('KEPT2 ')
    await again.click(reopened.getByRole('button', { name: 'Restore', exact: true }))
    await step(again, state => current(state)?.text === text)
    await again.click(shownNote(reopened))
    await again.press(reopened, 'Mod+S')
    await until(async () => (await readFile(path.join(again.notes, note(4)), 'utf8')) === text, 'the save to land')
    await until(async () => (await draftsLeft(again)).length === 0, 'the draft to go')
    await again.quit()
  })

  it('opens a note gone by the next start as a tab on its old path with its draft, which never saves there', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(8))
    const typed = await typeInNote(instance, editor, 'GONE1 ')
    const text = current(typed)!.text!
    await until(async () => (await drafts(instance)).some(kept => kept.path === note(8) && kept.text === text), 'the draft to hold the text')
    await crashed(instance)
    await rm(path.join(instance.notes, note(8)))

    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    const offered = await step(again, state => currentTab(state) === note(8) && state.noteBar !== null)
    expect(offered.noteBar).toContain(GONE_BAR)
    expect(offered.noteBar).toContain('A draft of it from')
    await again.click(reopened.getByRole('button', { name: 'Restore', exact: true }))
    const restored = await step(again, state => current(state)?.text === text)
    expect(restored.title).toBe(`${note(8)} (unsaved)`)
    await again.click(shownNote(reopened))
    await again.press(reopened, 'Mod+S')
    const refused = await step(again, state => state.noteBar?.includes(GONE_BAR) === true)
    expect(refused.disk.files).not.toContain(note(8))
    expect((await quitWithKeys(again, reopened)).exitCode).toBe(0)

    const last = await start(context, { after: again })
    const page = await last.editor()
    await step(last, state => state.noteBar?.includes('A draft of it from') === true)
    await last.click(page.getByRole('button', { name: 'Discard', exact: true }))
    await until(async () => (await draftsLeft(last)).length === 0, 'the draft to go')
    const discarded = await step(last, state => state.noteBar?.includes('A draft of it from') === false)
    expect(discarded.disk.files).not.toContain(note(8))
    await last.quit()
  })

  it('keeps a draft offered and not answered through typing, a save and another start, until Restore brings it', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await openFromFiles(instance, editor, note(9))
    const typed = await typeInNote(instance, editor, 'OFFER1 ')
    const text = current(typed)!.text!
    await until(async () => (await drafts(instance)).some(kept => kept.path === note(9) && kept.text === text), 'the draft to hold the text')
    await crashed(instance)

    // Typed over with the offer not answered, then saved
    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    await step(again, state => currentTab(state) === note(9) && state.noteBar?.includes('A draft of this note') === true)
    const over = await typeInNote(again, reopened, 'TYPED1 ')
    const saved = current(over)!.text!
    await until(async () => (await drafts(again)).some(kept => kept.text === saved), 'the draft to hold what was typed')
    await again.press(reopened, 'Mod+S')
    await until(async () => (await readFile(path.join(again.notes, note(9)), 'utf8')) === saved, 'the save to land')
    const still = await step(again, state => state.title === note(9))
    expect(still.noteBar).toContain('A draft of this note')
    expect((await quitWithKeys(again, reopened)).exitCode).toBe(0)

    const last = await start(context, { after: again })
    const page = await last.editor()
    const offered = await step(last, state => currentTab(state) === note(9) && state.noteBar?.includes('A draft of this note') === true)
    expect(current(offered)?.text).toBe(saved)
    await last.click(page.getByRole('button', { name: 'Restore', exact: true }))
    await step(last, state => current(state)?.text === text)
    await last.quit()
  })

  // The tab of a deleted note holds the one copy of its text, and the note made again at the path is offered it
  it('keeps the unsaved text of a deleted note through a Discard in the note made again, over a crash', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await binned(instance)
    await openFromFiles(instance, editor, note(4))
    const typed = await typeInNote(instance, editor, 'ONLY1 ')
    const text = current(typed)!.text!
    await deleteInFiles(instance, editor, note(4))
    await until(async () => (await drafts(instance)).some(kept => kept.text === text), 'the draft to hold the text')
    await makeAgain(instance, editor, note(4))
    const offered = await step(instance, state => state.noteBar?.includes('A draft of this note') === true)
    expect(noteTabs(offered).map(tab => tab.text)).toEqual([`${note(4)} (unsaved)`, note(4)])
    await instance.click(editor.getByRole('button', { name: 'Discard', exact: true }))
    await step(instance, state => state.noteBar === null)
    expect((await drafts(instance)).map(kept => kept.text)).toEqual([text])
    await crashed(instance)

    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    await step(again, state => currentTab(state) === note(4) && state.noteBar?.includes('A draft of this note') === true)
    await again.click(reopened.getByRole('button', { name: 'Restore', exact: true }))
    await step(again, state => current(state)?.text === text)
    await again.quit()
  })

  it('keeps the unsaved text of two deleted notes of one path as one tab is typed in, over a crash', async context => {
    const instance = await start(context, { seeded: true })
    const editor = await instance.editor()
    await binned(instance)
    await openFromFiles(instance, editor, note(4))
    await typeInNote(instance, editor, 'FIRST1 ')
    await deleteInFiles(instance, editor, note(4))
    await until(async () => (await drafts(instance)).some(kept => kept.text?.includes('FIRST1 ')), 'the first draft')
    await makeAgain(instance, editor, note(4))
    const second = current(await typeInNote(instance, editor, 'SECOND1 '))!.text!
    await deleteInFiles(instance, editor, note(4))
    await until(async () => (await drafts(instance)).some(kept => kept.text === second), 'the second draft')
    await instance.click(editor.locator(`[data-hetu-tab][title="${note(4)}"]`).first())
    await step(instance, state => current(state)?.text?.includes('FIRST1 ') === true)
    const first = current(await typeInNote(instance, editor, 'FIRST2 '))!.text!
    await until(async () => (await drafts(instance)).some(kept => kept.text === first), 'the first draft again')
    await crashed(instance)

    const again = await start(context, { after: instance })
    const reopened = await again.editor()
    const texts: string[] = []
    for (const words of ['A draft of it from', 'Another draft of it from']) {
      await step(again, state => state.noteBar?.includes(words) === true)
      await again.click(reopened.getByRole('button', { name: 'Restore', exact: true }))
      await step(again, state => current(state)?.text !== '' && !texts.includes(current(state)?.text ?? ''))
      texts.push(current(await step(again, () => true))!.text!)
    }
    expect(texts).toEqual([first, second])
    await again.quit()
  })
})
