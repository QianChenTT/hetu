import type { Worker } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, until, workersPage } from './helpers.ts'
import { caretAt, commit, compose, doc, edits, settle, started, type View } from './marking.ts'

// EP-19.14 (C11): a plugin's edit sent while the human composes with an input method waits for the composition to end,
// then lands beside the composed text, which stays whole

afterEach(cleanup)

type Editing = {
  ctx: { editor: Record<string, (...args: unknown[]) => Promise<unknown>> }
  sent?: Promise<unknown>
}

describe('an edit while the human composes', () => {
  it('lands after the composition, the composed text whole', async () => {
    const { app, editor } = await started('hello world', { footnotes: edits })
    const host = await workersPage(app, 'footnotes')
    await until(() => host.workers().length === 1)
    const worker = host.workers()[0] as Worker
    await until(async () => (await worker.evaluate(() => (globalThis as unknown as Editing).ctx.editor.instances!() as Promise<unknown[]>)).length === 1)
    await caretAt(editor, 5)
    await compose(app, 'ni')
    await settle(editor)
    expect(await doc(editor)).toBe('helloni world')
    // The plugin reads the note mid-composition and edits its end, the answer kept for later
    await worker.evaluate(async () => {
      const scope = globalThis as unknown as Editing
      const [note] = await scope.ctx.editor.instances!() as { instance: string }[]
      const { text, version } = await scope.ctx.editor.read!(note!.instance) as { text: string, version: number }
      scope.sent = scope.ctx.editor.edit!(note!.instance, version, [text.length, [0, '!']]).then(
        result => ({ ok: true, result }),
        (err: { code?: string }) => ({ ok: false, code: err.code ?? 'failed' }),
      )
    })
    await settle(editor)
    await settle(editor)
    const composing = () => editor.evaluate(() => {
      const content = document.querySelector('.editor:not([hidden]) .cm-content') as unknown as { cmTile: { root: { view: View } } }
      return content.cmTile.root.view.composing
    })
    expect(await doc(editor)).toBe('helloni world')
    expect(await composing()).toBe(true)
    await commit(app, '你好')
    const answer = await worker.evaluate(() => (globalThis as unknown as Editing).sent)
    await settle(editor)
    expect(answer).toMatchObject({ ok: true })
    expect(await composing()).toBe(false)
    expect(await doc(editor)).toBe('hello你好 world!')
  })
})
